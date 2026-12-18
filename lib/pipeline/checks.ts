// Spec §6 check + enrich. Free first (Apollo People API Search, 0 credits), then the X-ray
// fallback for thin coverage, then paid enrichment (headcount, job postings) behind the
// CreditGuard. Every Apollo response is cached, so a re-run never pays twice.
import { eq } from "drizzle-orm";
import { db } from "../../db/client";
import { companies, contacts, peopleChecks } from "../../db/schema";
import type { RadarConfig } from "../config";
import { remoteSignalMatters } from "../domain/evaluate";
import { evaluateTitles, isFounderTitle, jobSignals } from "../domain/titles";
import type { CheckKind } from "../domain/vocab";
import { CreditCapError, CreditGuard, enrichOrganization, jobPostings, searchPeople, type ApolloOrg, type ApolloPeople } from "../sources/apollo";
import { readRemoteSignal, type RemoteFacts } from "../sources/website";
import { headlineNamesCompany, xray, type XrayHit } from "../sources/xray";
import { addDays, monthKey } from "../domain/basics";
import { cached, peekCached, storeCached } from "./cache";
import { needsEnrichment } from "./evaluate-all";
import { addSignal, insertContact, isInPlay, type CompanyRow } from "./store";

export interface CheckContext {
  cfg: RadarConfig;
  apolloKey: string | null;
  searchKey: string | null;
  guard: CreditGuard;
  asOf: string;
  /** Re-check companies whose last people check is older than this (monthly run). */
  recheckOlderThanDays: number | null;
  log: (s: string) => void;
  errors: string[];
}


export async function recordCheck(c: CompanyRow, kind: CheckKind, source: "apollo" | "xray" | "web", result: string, profileCount: number | null, titles: string[], evidenceUrl: string | null, asOf: string) {
  const d = await db();
  await d.insert(peopleChecks).values({ companyId: c.id, kind, source, result, profileCount, matchingTitles: titles, evidenceUrl });
  if (result === "leader_found") {
    await addSignal({
      companyId: c.id,
      type: kind === "finance" ? "finance_leader_found" : "ops_leader_found",
      date: asOf,
      summary: `${kind === "finance" ? "Finance" : "Ops"} leader found: ${titles.join(", ")} (${source})`,
      evidenceUrl,
      dedupeKey: `leader:${kind}:${c.id}:${titles.join("|").toLowerCase()}`,
    });
  }
}

const addContact = (c: CompanyRow, name: string, title: string, linkedinUrl: string | null, source: string) => insertContact({ companyId: c.id, name, title, linkedinUrl, source });

/** Apollo people search (free) for active companies not checked yet, or due for a re-check. */
export async function freeChecks(list: readonly CompanyRow[], ctx: CheckContext): Promise<number> {
  if (!ctx.apolloKey) return 0;
  const d = await db();
  const min = ctx.cfg.checks.minProfilesForCoverage;
  let n = 0;
  for (const c of list) {
    if (!c.domain || !isInPlay(c)) continue;
    const due = !c.peopleCheckedAt || (ctx.recheckOlderThanDays !== null && c.peopleCheckedAt.toISOString().slice(0, 10) < addDays(ctx.asOf, -ctx.recheckOlderThanDays));
    if (!due) continue;
    try {
      // A re-check must ask again, so the cache key carries the month.
      const people = await cached<ApolloPeople>("apollo_people", `${c.domain}:${monthKey(ctx.asOf)}`, () => searchPeople(ctx.apolloKey!, c.domain!));
      const titles = people.people.map((p) => p.title).filter(Boolean);
      const fin = evaluateTitles(titles, people.profileCount, "finance", min);
      const ops = evaluateTitles(titles, people.profileCount, "ops", min);
      await recordCheck(c, "finance", "apollo", fin.result, people.profileCount, fin.matchingTitles, null, ctx.asOf);
      await recordCheck(c, "ops", "apollo", ops.result, people.profileCount, ops.matchingTitles, null, ctx.asOf);
      for (const p of people.people.filter((p) => isFounderTitle(p.title))) {
        const name = [p.firstName, p.lastNameObfuscated].filter(Boolean).join(" ");
        if (name) await addContact(c, name, p.title, null, "apollo");
      }
      // A later X-ray result can only add a leader; it never downgrades an Apollo "found".
      await d.update(companies).set({ financeCheck: fin.result, opsCheck: ops.result, xrayDoneAt: null, peopleCheckedAt: new Date() }).where(eq(companies.id, c.id));
      n++;
    } catch (e) {
      ctx.errors.push(`apollo people ${c.domain}: ${(e as Error).message.slice(0, 160)}`);
    }
  }
  return n;
}

/**
 * Website remote-first check for companies in "remote" countries (config regions.countries). Companies
 * closed for lacking the signal are looked at again after `remoteRecheckAfterDays`, so a team
 * that goes remote comes back on its own.
 */
export async function remoteChecks(list: readonly CompanyRow[], ctx: Pick<CheckContext, "cfg" | "asOf" | "log">): Promise<number> {
  const d = await db();
  const staleBefore = addDays(ctx.asOf, -ctx.cfg.checks.remoteRecheckAfterDays);
  const due = list.filter(
    (c) =>
      c.domain &&
      remoteSignalMatters(c, ctx.cfg) &&
      (isInPlay(c) || c.flags.includes("not_remote_first") || c.flags.includes("sector_needs_remote_or_local")) &&
      (!c.remoteCheckedAt || c.remoteCheckedAt.toISOString().slice(0, 10) < staleBefore),
  );
  const cap = ctx.cfg.caps.remoteChecksPerRun;
  if (due.length > cap) ctx.log(`[checks] remote checks: ${due.length} due, cap ${cap}; the rest waits for the next run`);
  let n = 0;
  for (const c of due.slice(0, cap)) {
    // v4: follows redirected sites' own careers links and reads job-board feeds; a remote job
    // counts only when open from Europe (v3 also counted US-only remote roles).
    const r = await cached<RemoteFacts>("site_remote_v4", `${c.domain}:${monthKey(ctx.asOf)}`, () => readRemoteSignal(c.domain!));
    // An unreachable site is not a "no": leave it unchecked so the next run tries again.
    if (r.error && !r.phrase) continue;
    await d.update(companies).set({ remoteEvidence: r.phrase ? `${r.phrase} (${r.url})` : null, remoteCheckedAt: new Date() }).where(eq(companies.id, c.id));
    n++;
  }
  return n;
}

/**
 * X-ray as the second finance check: for every company where research (or Apollo) found no
 * finance leader, once per check. A hit closes the gap; a miss keeps the earlier result. Also
 * founder LinkedIn URLs for candidates and qualified.
 */
export async function xrayChecks(list: readonly CompanyRow[], ctx: CheckContext): Promise<number> {
  if (!ctx.searchKey) return 0;
  const d = await db();
  let queries = 0;
  let capLogged = false;
  const cap = ctx.cfg.caps.xrayQueriesPerRun;
  // Cache hits are free and never count against the cap; null means the budget is spent.
  const search = async (kind: "finance" | "founder", c: CompanyRow): Promise<XrayHit[] | null> => {
    const key = `${kind}:${c.name}:${monthKey(ctx.asOf)}`;
    const hit = await peekCached<XrayHit[]>("xray", key);
    // Hits cached before decision 35 were matched more loosely: hold them to the same rule.
    if (hit !== undefined) return hit.filter((h) => headlineNamesCompany(h.title, c.name));
    if (queries >= cap) {
      if (!capLogged) ctx.log(`[checks] X-ray cap (${cap}) reached; the rest waits for the next run`);
      capLogged = true;
      return null;
    }
    queries++;
    const hits = await xray(ctx.searchKey!, c.name, kind);
    await storeCached("xray", key, hits);
    return hits;
  };
  const inPlay = list.filter(isInPlay);
  // Pass 1, the finance second check, gets the budget first; pass 2 (founder LinkedIn URLs, a
  // nice-to-have) uses what is left.
  for (const c of inPlay) {
    if (c.financeCheck === null || c.financeCheck === "leader_found" || c.xrayDoneAt) continue;
    try {
      const hits = await search("finance", c);
      if (hits === null) break;
      if (hits.length) {
        await recordCheck(c, "finance", "xray", "leader_found", null, hits.map((h) => h.title), hits[0]!.url, ctx.asOf);
        for (const h of hits) await addContact(c, h.name, h.title, h.url, "xray");
      }
      await d.update(companies).set({ ...(hits.length ? { financeCheck: "leader_found" } : {}), xrayDoneAt: new Date() }).where(eq(companies.id, c.id));
    } catch (e) {
      ctx.errors.push(`xray ${c.name}: ${(e as Error).message.slice(0, 160)}`);
    }
  }
  for (const c of inPlay) {
    if (!(c.state === "candidate" || c.state === "qualified" || c.manual) || (await hasFounderLinkedin(c.id))) continue;
    try {
      const founders = await search("founder", c); // monthly key: a miss is retried next month, not every run
      if (founders === null) break;
      for (const f of founders.slice(0, 2)) await addContact(c, f.name, f.title, f.url, "xray");
    } catch (e) {
      ctx.errors.push(`xray ${c.name}: ${(e as Error).message.slice(0, 160)}`);
    }
  }
  return queries;
}

async function hasFounderLinkedin(companyId: string): Promise<boolean> {
  const d = await db();
  const rows = await d.select({ url: contacts.linkedinUrl, title: contacts.title }).from(contacts).where(eq(contacts.companyId, companyId));
  return rows.some((r) => r.url && isFounderTitle(r.title ?? ""));
}

/**
 * Paid: organization enrichment (headcount) for candidates and manual adds, then job postings
 * once an Apollo org id is known. Stops at the first cap and reports it; never overspends.
 */
export async function enrich(list: readonly CompanyRow[], ctx: CheckContext, stale: ReadonlySet<string>): Promise<{ enriched: number; capHit: string | null }> {
  if (!ctx.apolloKey) return { enriched: 0, capHit: null };
  const d = await db();
  let enriched = 0;
  for (const c of list.filter((c) => needsEnrichment(c, stale)).sort((a, b) => b.score - a.score)) {
    try {
      // Keyed by month: a same-month re-run is free; a monthly re-enrichment (new round) asks again.
      const org = await cached<ApolloOrg | null>("apollo_org", `${c.domain}:${monthKey(ctx.asOf)}`, () => enrichOrganization(ctx.apolloKey!, c.domain!, ctx.guard));
      await d
        .update(companies)
        .set(org ? { enrichedAt: new Date(), headcount: org.headcount, headcountSource: "apollo", apolloOrgId: org.id, linkedinUrl: org.linkedinUrl ?? c.linkedinUrl, founded: c.founded ?? org.foundedYear } : { enrichedAt: new Date() })
        .where(eq(companies.id, c.id));
      enriched++;
      if (!org) continue;
      if (c.headcount !== null && org.headcount !== null && Math.abs(org.headcount - c.headcount) >= Math.max(3, 0.2 * c.headcount)) {
        await addSignal({ companyId: c.id, type: "headcount_change", date: ctx.asOf, summary: `Headcount ${c.headcount} → ${org.headcount}`, dedupeKey: `hc:${c.id}:${org.headcount}` });
      }
      const posts = await cached<{ title: string; url: string | null }[]>("apollo_jobs", `${org.id}:${monthKey(ctx.asOf)}`, () => jobPostings(ctx.apolloKey!, org.id, ctx.guard));
      // Finance and ops flags follow the open-role check; a new posting reaches them through its signal.
      const seen = jobSignals(posts.map((p) => p.title));
      await d.update(companies).set({ jobs: { ...seen, finance: c.jobs?.finance ?? false, ops: c.jobs?.ops ?? false }, jobsCheckedAt: new Date() }).where(eq(companies.id, c.id));
      for (const p of posts) {
        const s = jobSignals([p.title]);
        if (s.finance || s.ops || s.founding) {
          await addSignal({ companyId: c.id, type: "job_posting", date: ctx.asOf, summary: `Job posted: ${p.title}`, evidenceUrl: p.url, dedupeKey: `job:${c.id}:${p.title.toLowerCase()}` });
        }
      }
    } catch (e) {
      if (e instanceof CreditCapError) return { enriched, capHit: e.message };
      ctx.errors.push(`apollo enrich ${c.domain}: ${(e as Error).message.slice(0, 160)}`);
    }
  }
  return { enriched, capHit: null };
}
