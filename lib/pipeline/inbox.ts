// Spec §5 manual adds: a name or domain from the Inbox tab becomes a `manual` company, merged
// into an existing record when one matches. Never auto-closed by hard filters.
import { and, eq, isNull } from "drizzle-orm";
import { db } from "../../db/client";
import { inbox } from "../../db/schema";
import { looksLikeDomain, nameStem, normalizeDomain } from "../domain/basics";
import { ingest, type IngestStats } from "./ingest";
import { cachedSite, cachedZefix } from "./resolve";
import { allCompanies, type Observation } from "./store";

export async function queueInbox(rows: readonly { input: string; note: string }[]): Promise<number> {
  const d = await db();
  let added = 0;
  for (const r of rows) {
    const res = await d.insert(inbox).values({ input: r.input, note: r.note }).onConflictDoNothing().returning({ id: inbox.id });
    added += res.length;
  }
  return added;
}

const countryFromTld = (domain: string) => (domain.endsWith(".ch") ? "CH" : domain.endsWith(".li") ? "LI" : null);

export async function observationFor(input: string, note: string): Promise<Observation> {
  const base = { source: "manual" as const, rounds: [], manualNote: note || null };
  if (looksLikeDomain(input)) {
    const domain = normalizeDomain(input);
    if (!domain) throw new Error(`not a usable domain: ${input}`);
    const site = await cachedSite(domain);
    const uid = site.uids.length === 1 ? site.uids[0]! : null;
    const country = uid ? "CH" : site.liRegisters.length ? "LI" : countryFromTld(domain);
    const name = site.title?.split(/\s+[|–—-]\s+/)[0]?.trim() || domain.split(".")[0]!;
    return { ...base, name, domain, uid, liRegister: site.liRegisters[0] ?? null, country, matchConfidence: "high", matchNote: uid ? "UID from Impressum" : "keyed by domain" };
  }
  const firms = (await cachedZefix(nameStem(input))).filter((f) => f.active && nameStem(f.name) === nameStem(input));
  if (firms.length === 1) return { ...base, name: firms[0]!.name, uid: firms[0]!.uid, country: "CH", canton: firms[0]!.canton, matchConfidence: "high", matchNote: "single exact Zefix match" };
  return { ...base, name: input, country: null, matchConfidence: "low", matchNote: firms.length ? `${firms.length} Zefix matches: add domain=… in Fix` : "no Zefix match: add domain=… or country=… in Fix" };
}

export async function processInbox(stats: IngestStats, log: (s: string) => void): Promise<{ processed: number; failed: number }> {
  const d = await db();
  const pending = await d.select().from(inbox).where(and(isNull(inbox.processedAt), isNull(inbox.error)));
  let processed = 0;
  let failed = 0;
  const byStem = pending.length ? new Map((await allCompanies()).map((c) => [nameStem(c.name), c])) : new Map();
  for (const row of pending) {
    try {
      const o = await observationFor(row.input, row.note);
      // Attach to a known company by name when no key matches (e.g. you typed a name we already track).
      if (!o.uid && !o.domain) {
        const known = byStem.get(nameStem(o.name));
        if (known) Object.assign(o, { uid: known.uid, domain: known.domain, fteId: known.fteId, country: known.country, matchConfidence: known.matchConfidence, matchNote: "matched a tracked company by name" });
      }
      const company = await ingest(o, stats);
      await d.update(inbox).set({ processedAt: new Date(), companyId: company.id }).where(eq(inbox.id, row.id));
      processed++;
    } catch (e) {
      failed++;
      const msg = (e as Error).message.slice(0, 200);
      log(`[inbox] ${row.input}: ${msg}`);
      await d.update(inbox).set({ error: msg }).where(eq(inbox.id, row.id));
    }
  }
  return { processed, failed };
}
