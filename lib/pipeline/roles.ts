// Open-role check: every advertised finance/ops role is held against the employer's own job board,
// careers page or ad on each run. Web research only proposes a role; this decides whether it is open.
import { and, eq } from "drizzle-orm";
import { db } from "../../db/client";
import { companies, signals } from "../../db/schema";
import { addDays } from "../domain/basics";
import { careersLinkOpen, decideRole, matchesRole, roleCheckOf, openRoleTitle, type RoleCheck, type RoleEvidence } from "../domain/roles";
import { jobSignals } from "../domain/titles";
import { boardGuesses, readBoard, type BoardRef } from "../sources/jobboards";
import { onEmployerHost, readAd, readCareers, type CareerLink } from "../sources/website";
import type { CheckContext } from "./checks";
import { addSignal, isInPlay, type CompanyRow } from "./store";

/** The employer's own host, a hosted job board or a Y Combinator job page: there a page speaks for the employer. */
export function employerControlled(url: string, domain: string | null): boolean {
  if (onEmployerHost(url, [domain])) return true;
  // A Y Combinator job page only counts on its own path, so the rest of the site never does.
  return onEmployerHost(url, ["ycombinator.com"]) && /^\/companies\/[^/]+\/jobs\//.test(new URL(url).pathname);
}

/** Boards the company's site links; only without any, boards named after its domain or name. */
export async function readEmployerSite(c: Pick<CompanyRow, "name" | "domain">): Promise<Pick<RoleEvidence, "boards"> & { links: CareerLink[] }> {
  const site = c.domain ? await readCareers(c.domain) : { boards: [], links: [] };
  const boards: RoleEvidence["boards"] = [];
  const read = async (ref: BoardRef, owned: boolean) => {
    const jobs = await readBoard(ref);
    if (jobs.length) boards.push({ name: `${ref.board}:${ref.org}`, owned, jobs });
  };
  for (const ref of site.boards) await read(ref, true);
  for (const { owned, ...ref } of boardGuesses(c.domain, c.name)) {
    if (boards.length) break;
    await read(ref, owned);
  }
  return { boards, links: site.links };
}

export const ROLE_SOURCES = { site: readEmployerSite, ad: readAd };

/** The first careers link that names the role and still leads to its ad. At most three pages are opened, each once. */
export async function openListing(claimed: string, links: readonly CareerLink[], readPage: typeof ROLE_SOURCES.ad): Promise<CareerLink | null> {
  const naming = new Map(links.filter((l) => matchesRole(claimed, l.title)).map((l) => [l.url, l]));
  for (const link of [...naming.values()].slice(0, 3)) {
    if (careersLinkOpen(claimed, await readPage(link.url))) return link;
  }
  return null;
}

/** Finance and ops job flags follow the roles still open. */
const syncJobFlags = async (c: CompanyRow) => {
  const d = await db();
  const posts = await d.select({ summary: signals.summary, detail: signals.detail }).from(signals).where(and(eq(signals.companyId, c.id), eq(signals.type, "job_posting")));
  const open = jobSignals(posts.filter((p) => roleCheckOf(p.detail)?.status !== "gone").map((p) => openRoleTitle(p.summary)));
  const jobs = { finance: open.finance, ops: open.ops, engineering: c.jobs?.engineering ?? false, founding: c.jobs?.founding ?? false };
  await d.update(companies).set({ jobs, jobsCheckedAt: new Date() }).where(eq(companies.id, c.id));
};

/**
 * A role research just reported: sets the job signals the score rewards and writes a job_posting
 * signal for "New this week". Reported again later, it counts as seen again, even after closing.
 */
export async function markOpenRole(c: CompanyRow, title: string, source: string | null, asOf: string): Promise<void> {
  const d = await db();
  const dedupeKey = `job:${c.id}:${title.toLowerCase()}`;
  const check: RoleCheck = { status: "unconfirmed", seenAt: asOf, checkedAt: null, title: null, location: null, reason: "reported by web research" };
  const added = await addSignal({ companyId: c.id, type: "job_posting", date: asOf, summary: `Open role: ${title}`, detail: { roleCheck: check }, evidenceUrl: source, dedupeKey });
  if (!added) {
    const [old] = await d.select().from(signals).where(eq(signals.dedupeKey, dedupeKey));
    if (old) {
      const prev = roleCheckOf(old.detail);
      await d
        .update(signals)
        .set({ detail: { ...(old.detail as object), roleCheck: prev && prev.status !== "gone" ? { ...prev, seenAt: asOf } : check }, evidenceUrl: source ?? old.evidenceUrl })
        .where(eq(signals.id, old.id));
    }
  }
  await syncJobFlags(c);
}

export interface RoleCounts {
  checked: number;
  live: number;
  unconfirmed: number;
  gone: number;
  closures_held: number;
}

export async function roleChecks(list: readonly CompanyRow[], ctx: Pick<CheckContext, "cfg" | "asOf" | "log" | "errors">, sources = ROLE_SOURCES): Promise<RoleCounts> {
  const d = await db();
  const counts: RoleCounts = { checked: 0, live: 0, unconfirmed: 0, gone: 0, closures_held: 0 };
  const inPlay = new Map(list.filter(isInPlay).map((c) => [c.id, c]));
  // A closed role stays closed until research reports it again; the longest unchecked go first.
  const rows = (await d.select().from(signals).where(eq(signals.type, "job_posting"))).filter((r) => inPlay.has(r.companyId) && roleCheckOf(r.detail)?.status !== "gone");
  const byCompany = new Map<string, typeof rows>();
  for (const r of rows) byCompany.set(r.companyId, [...(byCompany.get(r.companyId) ?? []), r]);
  const lastCheck = (posts: typeof rows) => posts.map((p) => roleCheckOf(p.detail)?.checkedAt ?? "").sort()[0] ?? "";
  const due = [...byCompany.entries()].sort((a, b) => lastCheck(a[1]).localeCompare(lastCheck(b[1])));
  const cap = ctx.cfg.caps.roleChecksPerRun;
  if (due.length > cap) ctx.log(`[roles] ${due.length} companies due, cap ${cap}; the rest waits for the next run`);

  const results: { p: (typeof rows)[number]; c: CompanyRow; check: RoleCheck; url: string | null }[] = [];
  for (const [companyId, posts] of due.slice(0, cap)) {
    const c = inPlay.get(companyId)!;
    try {
      const site = await sources.site(c);
      for (const p of posts) {
        const prev = roleCheckOf(p.detail);
        const claimed = openRoleTitle(p.summary);
        const listing = await openListing(claimed, site.links, sources.ad);
        // A listing already answers it, so the stored ad is read only without one.
        const ad = !listing && p.evidenceUrl && employerControlled(p.evidenceUrl, c.domain) ? await sources.ad(p.evidenceUrl) : null;
        const verdict = decideRole(claimed, { boards: site.boards, listing, ad });
        const seenAt = verdict.status === "live" ? ctx.asOf : (prev?.seenAt ?? p.date);
        const expired = verdict.status === "unconfirmed" && seenAt < addDays(ctx.asOf, -ctx.cfg.checks.unconfirmedRoleMaxDays);
        const check: RoleCheck = {
          status: expired ? "gone" : verdict.status,
          seenAt,
          checkedAt: ctx.asOf,
          title: verdict.title,
          location: verdict.location,
          reason: expired ? `no employer ad confirmed it within ${ctx.cfg.checks.unconfirmedRoleMaxDays} days` : verdict.reason,
        };
        results.push({ p, c, check, url: verdict.url ?? p.evidenceUrl });
      }
    } catch (e) {
      // An unreachable board is not a "no": the role keeps its last status until the next run.
      ctx.errors.push(`role check ${c.name}: ${(e as Error).message.slice(0, 160)}`);
    }
  }

  // Most roles closing at once points at a changed feed or a matching bug, not at the market.
  const closures = results.filter((r) => r.check.status === "gone");
  const hold = closures.length >= ctx.cfg.checks.roleClosureAlarmMin && closures.length > results.length * ctx.cfg.checks.roleClosureAlarmShare;
  if (hold) ctx.errors.push(`role check: ${closures.length} of ${results.length} roles would close at once; held for review, nothing closed`);

  const touched = new Set<CompanyRow>();
  for (const { p, c, check, url } of results) {
    counts.checked++;
    if (hold && check.status === "gone") {
      counts.closures_held++;
      continue;
    }
    counts[check.status]++;
    const prev = roleCheckOf(p.detail);
    await d.update(signals).set({ detail: { ...(p.detail as object), roleCheck: check }, evidenceUrl: url }).where(eq(signals.id, p.id));
    if (prev?.status !== check.status) {
      await d.update(companies).set({ lastChange: new Date() }).where(eq(companies.id, c.id));
      ctx.log(`[roles] ${c.name}: ${openRoleTitle(p.summary)} -> ${check.status} (${check.reason})`);
    }
    touched.add(c);
  }
  for (const c of touched) await syncJobFlags(c);
  return counts;
}
