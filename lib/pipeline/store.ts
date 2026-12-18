// Company records: find by key, merge an observation in, record rounds and signals. Merges only
// fill gaps or union lists; a field set by an override or by you is never replaced here.
import { and, eq, ne, sql, type SQL } from "drizzle-orm";
import { db } from "../../db/client";
import { companies, contacts, inbox, outreach, peopleChecks, rounds, signals } from "../../db/schema";
import type { RoundFact } from "../domain/evaluate";
import type { MatchConfidence, SignalType, Source, Stage } from "../domain/vocab";

export type CompanyRow = typeof companies.$inferSelect;
export type RoundRow = typeof rounds.$inferSelect;

export const toRoundFact = (r: RoundRow): RoundFact => ({ date: r.date, amountChf: r.amountChf, stage: r.stage as Stage, source: r.source as Source });

/**
 * Still worth work (checks, tracking, classification): not closed, or a manual add you have not
 * marked do-not-contact (spec §5: manual adds are never auto-closed).
 */
export const isInPlay = (c: Pick<CompanyRow, "state" | "manual" | "closeReason">) => c.state !== "closed" || (c.manual && c.closeReason !== "do_not_contact");

export interface ObservedRound {
  /** Defaults to the observation's source. */
  source?: Source;
  date: string;
  amount: number | null;
  currency: string | null;
  amountChf: number | null;
  stage: Stage;
  sourceRef: string;
  confidence: string;
  evidenceUrl: string | null;
}

export interface Observation {
  source: Source;
  name: string;
  uid?: string | null;
  liRegister?: string | null;
  domain?: string | null;
  fteId?: string | null;
  country: string | null;
  canton?: string | null;
  city?: string | null;
  description?: string | null;
  founded?: number | null;
  sourceSectors?: string[];
  investors?: string[];
  kapitalradarTier?: string | null;
  founders?: string[];
  rounds: ObservedRound[];
  /** Gazette increases not scored as financing (options, set-offs): signals only, never rounds. */
  otherIncreases?: { date: string; ref: string; tier: string; evidenceUrl: string }[];
  matchConfidence?: MatchConfidence;
  matchNote?: string | null;
  manualNote?: string | null;
}

export async function findCompany(keys: { uid?: string | null; domain?: string | null; fteId?: string | null }): Promise<CompanyRow | undefined> {
  const d = await db();
  for (const [col, v] of [
    [companies.uid, keys.uid],
    [companies.domain, keys.domain],
    [companies.fteId, keys.fteId],
  ] as const) {
    if (!v) continue;
    const [row] = await d.select().from(companies).where(eq(col, v));
    if (row) return row;
  }
  return undefined;
}

/** A key is free unless another company already holds it. */
async function keyFree(col: typeof companies.uid | typeof companies.domain | typeof companies.fteId, value: string | null | undefined, selfId?: string): Promise<boolean> {
  if (!value) return false;
  const d = await db();
  const cond: SQL[] = [eq(col, value)];
  if (selfId) cond.push(ne(companies.id, selfId));
  const [hit] = await d.select({ id: companies.id }).from(companies).where(and(...cond));
  return !hit;
}

const union = (a: readonly string[], b: readonly string[] | undefined) => [...new Set([...a, ...(b ?? [])])];

export interface UpsertResult {
  company: CompanyRow;
  isNew: boolean;
  newRounds: ObservedRound[];
}

/** `known`: the caller's lookup by the same keys, when they have not changed since (saves a query). */
export async function upsertObservation(o: Observation, known?: CompanyRow | null): Promise<UpsertResult> {
  const d = await db();
  const existing = known === undefined ? await findCompany(o) : (known ?? undefined);
  let company: CompanyRow;
  let isNew = false;
  if (!existing) {
    const [row] = await d
      .insert(companies)
      .values({
        uid: o.uid ?? null,
        liRegister: o.liRegister ?? null,
        domain: o.domain ?? null,
        fteId: o.fteId ?? null,
        name: o.name,
        country: o.country,
        canton: o.canton ?? null,
        city: o.city ?? null,
        description: o.description ?? null,
        founded: o.founded ?? null,
        sourceSectors: o.sourceSectors ?? [],
        investors: o.investors ?? [],
        kapitalradarTier: o.kapitalradarTier ?? null,
        sources: [o.source],
        matchConfidence: o.matchConfidence ?? "high",
        matchNote: o.matchNote ?? null,
        manual: o.source === "manual",
        manualNote: o.manualNote ?? null,
        lastChange: new Date(),
      })
      .returning();
    company = row!;
    isNew = true;
  } else {
    const e = existing;
    const set: Partial<typeof companies.$inferInsert> = {
      sources: union(e.sources, [o.source]),
      investors: union(e.investors, o.investors),
      sourceSectors: union(e.sourceSectors, o.sourceSectors),
      name: e.name || o.name,
      country: e.country ?? o.country,
      canton: e.canton ?? o.canton ?? null,
      city: e.city ?? o.city ?? null,
      description: (o.description?.length ?? 0) > (e.description?.length ?? 0) ? o.description : e.description,
      founded: e.founded ?? o.founded ?? null,
      kapitalradarTier: o.kapitalradarTier ?? e.kapitalradarTier,
      liRegister: e.liRegister ?? o.liRegister ?? null,
      manual: e.manual || o.source === "manual",
      manualNote: o.manualNote ? [e.manualNote, o.manualNote].filter(Boolean).join(" | ") : e.manualNote,
    };
    // Keys: fill gaps only, never steal a key another record holds (that is a merge, done by you).
    if (!e.uid && (await keyFree(companies.uid, o.uid, e.id))) set.uid = o.uid;
    if (!e.domain && (await keyFree(companies.domain, o.domain, e.id))) set.domain = o.domain;
    if (!e.fteId && (await keyFree(companies.fteId, o.fteId, e.id))) set.fteId = o.fteId;
    // A better match replaces a weaker one; an accepted (override) match is never downgraded.
    if (o.matchConfidence === "high" && e.matchConfidence === "low") Object.assign(set, { matchConfidence: "high", matchNote: o.matchNote ?? e.matchNote, canton: o.canton ?? e.canton });
    const [row] = await d.update(companies).set(set).where(eq(companies.id, e.id)).returning();
    company = row!;
  }

  const newRounds: ObservedRound[] = [];
  for (const r of o.rounds) {
    const inserted = await d
      .insert(rounds)
      .values({ companyId: company.id, date: r.date, amount: r.amount, currency: r.currency, amountChf: r.amountChf, stage: r.stage, source: r.source ?? o.source, sourceRef: r.sourceRef, confidence: r.confidence, evidenceUrl: r.evidenceUrl })
      .onConflictDoNothing()
      .returning({ id: rounds.id });
    if (inserted.length) newRounds.push(r);
  }

  for (const name of o.founders ?? []) await insertContact({ companyId: company.id, name, title: "Founder", linkedinUrl: null, source: o.source });
  return { company, isNew, newRounds };
}

async function isDoNotContact(companyId: string): Promise<boolean> {
  const d = await db();
  const [row] = await d.select({ dnc: outreach.doNotContact }).from(outreach).where(eq(outreach.companyId, companyId));
  return row?.dnc ?? false;
}

/**
 * The only way contacts are written (spec §11, nDSG): never for a do-not-contact company. An
 * existing contact gets the newer title and, when known, the LinkedIn URL.
 */
export async function insertContact(c: { companyId: string; name: string; title: string; linkedinUrl: string | null; source: string }): Promise<void> {
  if (await isDoNotContact(c.companyId)) return;
  const d = await db();
  await d
    .insert(contacts)
    .values(c)
    .onConflictDoUpdate({ target: [contacts.companyId, contacts.name], set: { title: c.title, ...(c.linkedinUrl ? { linkedinUrl: c.linkedinUrl } : {}) } });
}

export async function addSignal(s: { companyId: string; type: SignalType; date: string; summary: string; detail?: object; evidenceUrl?: string | null; dedupeKey: string }): Promise<boolean> {
  const d = await db();
  const res = await d
    .insert(signals)
    .values({ companyId: s.companyId, type: s.type, date: s.date, summary: s.summary, detail: s.detail ?? {}, evidenceUrl: s.evidenceUrl ?? null, dedupeKey: s.dedupeKey })
    .onConflictDoNothing()
    .returning({ id: signals.id });
  if (res.length) await d.update(companies).set({ lastChange: new Date() }).where(eq(companies.id, s.companyId));
  return res.length > 0;
}

/** Merge `fromId` into `intoId` (a Sheet "merge=<id>" fix): children move, the duplicate goes. */
export async function mergeCompanies(fromId: string, intoId: string): Promise<void> {
  if (fromId === intoId) return;
  const d = await db();
  const [from] = await d.select().from(companies).where(eq(companies.id, fromId));
  const [into] = await d.select().from(companies).where(eq(companies.id, intoId));
  if (!from || !into) throw new Error(`merge ${fromId} → ${intoId}: company not found`);
  // Round and signal keys are global (source ref, dedupe key), so moving them never collides.
  await d.update(rounds).set({ companyId: intoId }).where(eq(rounds.companyId, fromId));
  await d.update(signals).set({ companyId: intoId }).where(eq(signals.companyId, fromId));
  await d.update(peopleChecks).set({ companyId: intoId }).where(eq(peopleChecks.companyId, fromId));
  await d.update(inbox).set({ companyId: intoId }).where(eq(inbox.companyId, fromId));
  for (const c of await d.select().from(contacts).where(eq(contacts.companyId, fromId))) {
    await insertContact({ companyId: intoId, name: c.name, title: c.title ?? "", linkedinUrl: c.linkedinUrl, source: c.source });
  }
  const [fromOutreach] = await d.select().from(outreach).where(eq(outreach.companyId, fromId));
  if (fromOutreach) {
    // Do-not-contact survives a merge from either side.
    await d
      .insert(outreach)
      .values({ ...fromOutreach, companyId: intoId })
      .onConflictDoUpdate({ target: outreach.companyId, set: { doNotContact: sql`${outreach.doNotContact} or excluded.do_not_contact` } });
    if (fromOutreach.doNotContact) await d.delete(contacts).where(eq(contacts.companyId, intoId));
  }
  await d.delete(companies).where(eq(companies.id, fromId));
  await d
    .update(companies)
    .set({
      uid: into.uid ?? from.uid,
      domain: into.domain ?? from.domain,
      fteId: into.fteId ?? from.fteId,
      sources: union(into.sources, from.sources),
      investors: union(into.investors, from.investors),
      manual: into.manual || from.manual,
      manualNote: [into.manualNote, from.manualNote].filter(Boolean).join(" | ") || null,
      lastChange: new Date(),
    })
    .where(eq(companies.id, intoId));
}

export async function allCompanies(): Promise<CompanyRow[]> {
  const d = await db();
  return d.select().from(companies);
}

export const trackedUids = async (): Promise<string[]> => (await allCompanies()).filter((c) => c.uid && isInPlay(c)).map((c) => c.uid!);
