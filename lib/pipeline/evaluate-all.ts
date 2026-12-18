// Re-derive every company's evaluation from its facts and write the machine fields (spec §2:
// transitions are automatic except the human ones). State changes become signals.
import { eq } from "drizzle-orm";
import { db } from "../../db/client";
import { companies, outreach, overrides, rounds } from "../../db/schema";
import type { RadarConfig, WarmPaths } from "../config";
import { evaluate, parseEmployeeRange, type CompanyFacts } from "../domain/evaluate";
import type { CheckResult, OutreachStatus, Sector } from "../domain/vocab";
import { addSignal, allCompanies, isInPlay, toRoundFact, type CompanyRow } from "./store";

/** German, French and Italian register suffixes for a company in liquidation. */
export const IN_LIQUIDATION = /\b(?:in liquidation|en liquidation|in liquidazione|in liq\.)/i;

export function hasWarmPath(c: Pick<CompanyRow, "investors" | "manualNote">, warm: WarmPaths): boolean {
  const investors = c.investors.map((i) => i.toLowerCase());
  const note = (c.manualNote ?? "").toLowerCase();
  return warm.investors.some((w) => investors.some((i) => i.includes(w.toLowerCase())) || note.includes(w.toLowerCase())) || warm.keywords.some((k) => note.includes(k.toLowerCase()));
}

/**
 * `statesBefore` (the run's starting states) turns on state_changed signals: pass it only on the
 * run's final evaluation, so intermediate passes (before Claude or the checks) never reach the digest.
 * Fixes from the Sheet are already written into the record (sync.applyFixes); only "exclude" is
 * a fact of its own.
 */
export async function evaluateAll(cfg: RadarConfig, warm: WarmPaths, asOf: string, statesBefore?: ReadonlyMap<string, string>): Promise<Record<string, number>> {
  const d = await db();
  const [all, roundRows, outreachRows, overrideRows] = await Promise.all([allCompanies(), d.select().from(rounds), d.select().from(outreach), d.select().from(overrides)]);
  const roundsBy = Map.groupBy(roundRows, (r) => r.companyId);
  const human = new Map(outreachRows.map((o) => [o.companyId, o]));
  const excluded = new Set(overrideRows.filter((o) => o.kind === "exclude").map((o) => o.companyId));
  const counts: Record<string, number> = {};

  for (const c of all) {
    const o = human.get(c.id);
    const facts: CompanyFacts = {
      country: c.country,
      canton: c.canton,
      sector: c.sector as Sector | null,
      manual: c.manual,
      rounds: (roundsBy.get(c.id) ?? []).map(toRoundFact),
      headcount: c.headcount,
      enriched: c.enrichedAt !== null,
      financeCheck: c.financeCheck as CheckResult | null,
      opsCheck: c.opsCheck as CheckResult | null,
      xrayDone: c.xrayDoneAt !== null,
      treasuryComplexity: c.treasuryComplexity,
      remoteFirst: c.remoteFirst || c.remoteEvidence !== null,
      remoteChecked: c.remoteCheckedAt !== null,
      warmPath: hasWarmPath(c, warm),
      jobs: c.jobs ?? null,
      outreachStatus: (o?.status ?? "") as OutreachStatus,
      doNotContact: o?.doNotContact ?? false,
      matchConfidence: c.matchConfidence as "high" | "low",
      excluded: excluded.has(c.id),
      ventureStyle: c.ventureStyle,
      hasUid: c.uid !== null,
      headcountRange: parseEmployeeRange(c.cbEmployees),
      // The register name says when a company is being wound up ("XY AG in Liquidation").
      companyStatus: c.cbStatus ?? c.webStatus ?? (IN_LIQUIDATION.test(c.name) ? "closed" : null),
    };
    const e = evaluate(facts, asOf, cfg);
    counts[e.state] = (counts[e.state] ?? 0) + 1;

    const before = statesBefore?.get(c.id);
    if (before !== undefined && before !== e.state && c.lastChecked !== null) {
      await addSignal({
        companyId: c.id,
        type: "state_changed",
        date: asOf,
        summary: `${before} → ${e.state}${e.closeReason ? ` (${e.closeReason})` : ""}`,
        detail: { from: before, to: e.state, closeReason: e.closeReason },
        dedupeKey: `state:${c.id}:${before}:${e.state}:${asOf}`,
      });
    }
    const next = {
      state: e.state,
      closeReason: e.closeReason,
      flags: e.flags,
      filters: e.filters,
      roleAngles: e.roleAngles,
      engagementFit: e.engagementFit,
      compHint: e.compHint,
      score: e.score,
      scoreParts: e.scoreParts,
      runwayMonthsLeft: e.runwayMonthsLeft,
      totalRaisedChf: e.totalRaisedChf,
    };
    // Most runs change little: write only rows whose evaluation moved (plus the first stamp).
    const changed = c.lastChecked === null || (Object.keys(next) as (keyof typeof next)[]).some((k) => canon(c[k]) !== canon(next[k]));
    if (changed) await d.update(companies).set({ ...next, lastChecked: new Date() }).where(eq(companies.id, c.id));
  }
  return counts;
}

/** Comparable form of a stored value: jsonb reorders keys and `real` columns round floats. */
function canon(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) =>
    typeof x === "number" ? Math.round(x * 1000) / 1000 : x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x,
  );
}

/**
 * Paid enrichment (headcount) only where it answers an open question: never-enriched candidates
 * and manual adds, or an in-play company with a new round since its last enrichment (`stale`).
 */
export const needsEnrichment = (c: CompanyRow, stale: ReadonlySet<string> = new Set()) =>
  c.domain !== null && ((c.enrichedAt === null && (c.state === "candidate" || (c.manual && isInPlay(c)))) || (stale.has(c.id) && isInPlay(c)));
