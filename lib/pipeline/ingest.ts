// resolve → store for one observation, with the change signals it implies. Sector comes from the
// rules mapping at ingest (instant); Claude refines it later only for companies still in play.
import { eq } from "drizzle-orm";
import { db } from "../../db/client";
import { companies } from "../../db/schema";
import { formatChfM, zurichDate } from "../domain/basics";
import { classificationHash, rulesClassification, type Classification, type ClassifierRun, type ClassifyInput } from "./classify";
import { resolve } from "./resolve";
import { addSignal, findCompany, isInPlay, upsertObservation, type CompanyRow, type Observation } from "./store";

export interface IngestStats {
  new: number;
  updated: number;
  newRounds: number;
  lowConfidence: number;
}

export const emptyIngestStats = (): IngestStats => ({ new: 0, updated: 0, newRounds: 0, lowConfidence: 0 });

export async function ingest(o: Observation, stats: IngestStats): Promise<CompanyRow> {
  const known = await findCompany(o);
  const needsResolution = !o.uid && (o.country === "CH" || o.country === "LI") && !(known?.uid || known?.liRegister || known?.matchConfidence === "high");
  if (needsResolution) {
    const r = await resolve({ name: o.name, country: o.country, website: o.domain ?? null, canton: o.canton ?? null });
    Object.assign(o, { uid: r.uid, liRegister: r.liRegister, domain: r.domain ?? o.domain, canton: r.canton ?? o.canton, matchConfidence: r.confidence, matchNote: r.note });
  } else if (!o.matchConfidence) {
    o.matchConfidence = o.uid || o.domain ? "high" : "low";
    o.matchNote ??= o.uid ? "UID given" : o.domain ? "keyed by domain" : "no website";
  }
  // Resolution may add a UID that matches another record, so only reuse the lookup without it.
  const { company, isNew, newRounds } = await upsertObservation(o, needsResolution ? undefined : (known ?? null));
  if (isNew) stats.new++;
  else stats.updated++;
  if (company.matchConfidence === "low") stats.lowConfidence++;

  if (isNew) {
    // Dated by the latest round, so a backfilled company with an old round stays out of the digest.
    const date = o.rounds.map((r) => r.date).sort().at(-1) ?? zurichDate(new Date());
    await addSignal({ companyId: company.id, type: "new_company", date, summary: `New: ${company.name} (${o.source})`, dedupeKey: `new:${company.id}` });
  }
  for (const r of newRounds) {
    stats.newRounds++;
    const isGazette = (r.source ?? o.source) === "kapitalradar";
    await addSignal({
      companyId: company.id,
      type: isGazette ? "capital_increase" : "round_announced",
      date: r.date,
      summary: isGazette ? "Capital increase scored likely financing (Kapitalradar)" : `Round: ${r.stage.replace("_", " ")} ${r.amountChf ? `CHF ${formatChfM(r.amountChf)}` : "amount n/a"}`,
      evidenceUrl: r.evidenceUrl,
      dedupeKey: `round:${r.source ?? o.source}:${r.sourceRef}`,
    });
  }
  for (const inc of o.otherIncreases ?? []) {
    await addSignal({ companyId: company.id, type: "capital_increase", date: inc.date, summary: `Capital increase (Kapitalradar: ${inc.tier.replace("_", " ")})`, evidenceUrl: inc.evidenceUrl, dedupeKey: `round:kapitalradar:${inc.ref}` });
  }
  return company.sector ? company : applyClassification(company, rulesClassification(classifyInput(company)), null);
}

export const classifyInput = (c: CompanyRow): ClassifyInput => ({
  name: c.name,
  description: c.description,
  website: c.domain,
  country: c.country,
  city: c.city,
  sourceSectors: c.sourceSectors,
  investors: c.investors.slice(0, 12),
});

async function applyClassification(company: CompanyRow, c: Classification, hash: string | null): Promise<CompanyRow> {
  const d = await db();
  // A sector fix (written by sync.applyFixes) always wins over the classifier.
  const fixed = company.sectorSource === "override";
  const [row] = await d
    .update(companies)
    .set({
      sector: fixed ? company.sector : c.sector,
      sectorSource: fixed ? "override" : c.source,
      treasuryComplexity: c.treasuryComplexity,
      remoteFirst: c.remoteFirst,
      ventureStyle: c.isVentureStartup,
      wedgeDraft: company.wedgeDraft || c.wedge || null,
      classificationHash: hash,
    })
    .where(eq(companies.id, company.id))
    .returning();
  return row!;
}

/**
 * Worth a Claude call: not overridden, input changed since the last Claude classification, and
 * still in play (open, manual, or closed only because of the rules-mapped sector).
 */
export function wantsClaude(c: CompanyRow): boolean {
  if (c.sectorSource === "override" || c.classificationHash === classificationHash(classifyInput(c))) return false;
  if (isInPlay(c)) return true;
  const fails = Object.entries(c.filters).filter(([, v]) => v === "fail").map(([k]) => k);
  return c.closeReason === "out_of_scope" && fails.length === 1 && fails[0] === "sector";
}

export async function classifyWithClaude(list: readonly CompanyRow[], classifier: ClassifierRun, concurrency = 3): Promise<number> {
  if (classifier.disabledReason) return 0;
  const todo = list.filter(wantsClaude).sort((a, b) => b.score - a.score);
  let next = 0;
  let done = 0;
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (next < todo.length && !classifier.disabledReason) {
        const c = todo[next++]!;
        const input = classifyInput(c);
        const result = await classifier.classify(input);
        // A rules fallback (backend error) keeps the hash empty, so a later run retries Claude.
        await applyClassification(c, result, result.source === "claude" ? classificationHash(input) : null);
        if (++done % 20 === 0) console.log(`[classify] ${done}/${todo.length}`);
      }
    }),
  );
  return done;
}
