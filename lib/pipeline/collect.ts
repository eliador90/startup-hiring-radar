// Spec §4 collect: sources → observations. No database writes here; ingest.ts merges them.
import type { RadarConfig } from "../config";
import { normalizeDomain, parseStage, toChf } from "../domain/basics";
import { cantonOf, isoCountry } from "../domain/places";
import { founderNames, getCompany, listRounds, type FteCompany, type FteRound } from "../sources/fte";
import { kapitalradarUrl, readKapitalradar } from "../sources/kapitalradar";
import { cached } from "./cache";
import type { Observation, ObservedRound } from "./store";

/** Company pages change slowly; a week-old copy is fine and keeps us far below the rate limit. */
export const cachedFteCompany = (id: string) => cached<FteCompany>("fte_company", id, () => getCompany(id), 7);

export interface Collected {
  observations: Observation[];
  counts: Record<string, number>;
  /** Per-company failures: reported in the run, never fatal for the whole source. */
  errors: string[];
}

/** funding.tech.eu rounds in [from, to] for every configured country, one observation per company. */
export async function collectFte(cfg: RadarConfig, countries: readonly string[], from: string, to: string, log: (s: string) => void): Promise<Collected> {
  const counts: Record<string, number> = {};
  const observations: Observation[] = [];
  const errors: string[] = [];
  for (const iso of countries) {
    const countryName = cfg.regions.countries[iso]?.fundingTechEuName;
    if (!countryName) throw new Error(`country ${iso} is not in config/radar.json regions.countries`);
    const listed = await listRounds({ country: countryName, from, to, minAmountEur: cfg.sources.minRoundEurForDetail });
    counts[`fte_rounds_${iso}`] = listed.length;
    const byCompany = new Map<string, FteRound[]>();
    for (const r of listed) byCompany.set(r.company.id, [...(byCompany.get(r.company.id) ?? []), r]);
    log(`[collect] funding.tech.eu ${iso}: ${listed.length} rounds ≥ €${cfg.sources.minRoundEurForDetail / 1e3}k, ${byCompany.size} companies`);
    for (const [id, listedRounds] of byCompany) {
      try {
        const o = fteObservation(await cachedFteCompany(id), listedRounds, cfg);
        if (o.undatedRounds) log(`[collect] ${o.name}: skipped ${o.undatedRounds} round(s) without a date`);
        observations.push(o);
      } catch (e) {
        errors.push(`funding.tech.eu company ${listedRounds[0]?.company.name ?? id}: ${(e as Error).message.slice(0, 200)}`);
      }
    }
  }
  return { observations, counts, errors };
}

export function fteObservation(c: FteCompany, listed: readonly FteRound[], cfg: RadarConfig): Observation & { undatedRounds: number } {
  const country = isoCountry(c.country);
  const native = new Map(listed.map((r) => [r.id, r]));
  let undatedRounds = 0;
  const rounds: ObservedRound[] = (c.rounds ?? []).flatMap((r) => {
    const n = native.get(r.id);
    // A round needs a date to count; the listing may know it when the company page does not.
    const date = r.date ?? n?.date ?? null;
    if (!date) {
      undatedRounds++;
      return [];
    }
    // Prefer the native CHF figure; otherwise EUR at the configured rate.
    const [amount, currency] = n?.currency === "CHF" && n.amountNative !== null ? [n.amountNative, "CHF"] : [r.amountEur, "EUR"];
    return [
      {
        date,
        amount,
        currency: amount === null ? null : currency,
        amountChf: toChf(amount, currency, cfg.fxChfPer),
        stage: parseStage(r.stage),
        sourceRef: r.id,
        confidence: n?.confidence ?? "listed",
        evidenceUrl: r.url,
      },
    ];
  });
  return {
    source: "funding_tech_eu",
    name: c.name,
    fteId: c.id,
    domain: normalizeDomain(c.website),
    country,
    city: c.city,
    canton: country === "CH" ? cantonOf(c.city) : null,
    description: c.description ?? null,
    founded: c.founded,
    sourceSectors: c.sectors ?? [],
    investors: c.investors ?? [],
    founders: founderNames(c),
    rounds,
    undatedRounds,
  };
}

/** Kapitalradar likely financings since `since`, plus capital increases of tracked companies. */
export async function collectKapitalradar(url: string, since: string, tracked: readonly string[], cfg: RadarConfig, log: (s: string) => void): Promise<Collected> {
  const snap = await readKapitalradar(url, since, tracked);
  log(`[collect] Kapitalradar release ${snap.releaseId} (snapshot ${snap.snapshotDate}): ${snap.increases.length} increases, ${snap.confirmations.length} confirmations since ${since}`);
  const byUid = new Map<string, Observation>();
  for (const inc of snap.increases) {
    const o =
      byUid.get(inc.uid) ??
      ({
        source: "kapitalradar",
        name: inc.name ?? inc.uid,
        uid: inc.uid,
        country: "CH",
        canton: inc.canton,
        description: inc.purpose,
        founded: inc.foundedOn ? Number(inc.foundedOn.slice(0, 4)) : null,
        kapitalradarTier: null,
        rounds: [],
        otherIncreases: [],
        matchConfidence: "high",
        matchNote: "UID from Kapitalradar",
      } satisfies Observation);
    // Only likely financings count as rounds; other increases (options, set-offs) are signals only.
    if (inc.tier === "likely_financing") {
      o.kapitalradarTier = "likely_financing";
      o.rounds.push({ date: inc.publishedAt, amount: null, currency: null, amountChf: null, stage: "unknown", sourceRef: inc.publicationId, confidence: inc.tier, evidenceUrl: kapitalradarUrl(inc.uid) });
    } else {
      o.otherIncreases!.push({ date: inc.publishedAt, ref: inc.publicationId, tier: inc.tier, evidenceUrl: kapitalradarUrl(inc.uid) });
    }
    byUid.set(inc.uid, o);
  }
  for (const c of snap.confirmations) {
    const o = byUid.get(c.uid);
    if (!o) continue;
    o.rounds.push({
      source: "startupticker",
      date: c.publishedAt,
      amount: c.statedAmount,
      currency: c.statedCurrency,
      amountChf: toChf(c.statedAmount, c.statedCurrency, cfg.fxChfPer),
      stage: parseStage(c.stage),
      sourceRef: c.sourceUrl,
      confidence: "confirmed",
      evidenceUrl: c.sourceUrl,
    });
  }
  return { observations: [...byUid.values()], counts: { kr_increases: snap.increases.length, kr_confirmations: snap.confirmations.length }, errors: [] };
}
