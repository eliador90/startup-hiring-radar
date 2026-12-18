// Advertised finance/ops leadership roles. A role counts as open only when the employer's own job
// board, careers page or ad shows it: aggregators and search results keep dead listings for months.
// Pure: titles and page text in, verdict out.
import { isLeaderTitle, jobSignals, norm } from "./titles";

export type RoleStatus = "live" | "unconfirmed" | "gone";

/** Kept in the job_posting signal's `detail.roleCheck`. No check yet reads as unconfirmed. */
export interface RoleCheck {
  status: RoleStatus;
  /** Last time research or a job board reported the role. */
  seenAt: string;
  checkedAt: string | null;
  /** Title as the employer's ad words it. */
  title: string | null;
  location: string | null;
  reason: string;
}

export function roleCheckOf(detail: unknown): RoleCheck | null {
  const c = (detail as { roleCheck?: RoleCheck } | null)?.roleCheck;
  return c && typeof c.status === "string" ? c : null;
}

export const openRoleTitle = (summary: string) => summary.replace(/^(Open role|Job posted): /, "").replace(/ \(from research notes\)$/, "");

/** Ad wordings for a leader role that say less on a person's profile, so they stay out of leader detection. */
const AD_FINANCE_LEADER = / (finance lead|lead finance|finanzleiter) /;
const AD_OPS_LEADER = / (chief of operations|chief operations officer|director of operations|operations director) /;
const JUNIOR = / (working student|werkstudent|werkstudentin|intern|internship|praktikum|praktikant|assistant|junior) /;

/** Does this advertised title fill the claimed role? The same words, or a leader of the same family. */
export function matchesRole(claimed: string, jobTitle: string): boolean {
  const job = norm(jobTitle);
  if (JUNIOR.test(job)) return false;
  if (job.includes(norm(claimed))) return true;
  const family = jobSignals([claimed]);
  return (family.finance && (isLeaderTitle(jobTitle, "finance") || AD_FINANCE_LEADER.test(job))) || (family.ops && (isLeaderTitle(jobTitle, "ops") || AD_OPS_LEADER.test(job)));
}

const CLOSED_NOTICE = /no longer available|no longer accepting|job (?:was|has been) removed|job (?:has )?expired|position (?:has been|is) filled|posting (?:has )?(?:closed|expired)|nicht mehr verfügbar|bereits besetzt/i;

export interface RoleJob {
  title: string;
  location: string;
  url?: string | null;
}

export interface RoleEvidence {
  /** Job boards read. `owned`: linked from the company's site or named after its full domain, so a missing role means something. */
  boards: { name: string; owned: boolean; jobs: RoleJob[] }[];
  /** A careers-page link naming the role whose own page still shows it (`careersLinkOpen`): the employer's word. */
  listing: RoleJob | null;
  /** The stored ad, when it sits on the employer's site or a hosted job board. `heading`: its page title and main heading. */
  ad: { url: string; gone: boolean; heading: string; text: string } | null;
}

export interface RoleVerdict {
  status: RoleStatus;
  url: string | null;
  title: string | null;
  location: string | null;
  reason: string;
}

const adClosed = (ad: NonNullable<RoleEvidence["ad"]>) => ad.gone || CLOSED_NOTICE.test(ad.text);

/**
 * Does a careers link still lead to the ad? Sites keep listing roles whose link now redirects to a
 * general jobs page. A page that cannot be read says nothing, so the listing stands.
 */
export function careersLinkOpen(claimed: string, page: RoleEvidence["ad"]): boolean {
  return !page || (!adClosed(page) && matchesRole(claimed, page.heading));
}

export function decideRole(claimed: string, e: RoleEvidence): RoleVerdict {
  const live = (job: RoleJob, reason: string): RoleVerdict => ({ status: "live", url: job.url ?? null, title: job.title, location: job.location || null, reason });
  const gone = (reason: string): RoleVerdict => ({ status: "gone", url: null, title: null, location: null, reason });
  const on = (jobs: readonly RoleJob[]) => jobs.find((j) => matchesRole(claimed, j.title));
  const owned = e.boards.filter((b) => b.owned);
  for (const b of owned) {
    const job = on(b.jobs);
    if (job) return live(job, `listed on ${b.name}`);
  }
  if (e.listing) return live({ ...e.listing, title: claimed }, "listed on the careers page");
  if (e.ad && adClosed(e.ad)) return gone(`the ad is closed: ${e.ad.url}`);
  // A job board may still give the location the ad page does not.
  if (e.ad && matchesRole(claimed, e.ad.heading)) return live({ title: claimed, location: on(e.boards.flatMap((b) => b.jobs))?.location ?? "", url: e.ad.url }, "the ad is online");
  const board = owned.find((b) => b.jobs.length);
  if (board) return gone(`not among ${board.jobs.length} jobs on ${board.name}`);
  // A board guessed from a name may belong to another firm: it only speaks when nothing else does.
  for (const b of e.boards) {
    const job = on(b.jobs);
    if (job) return live(job, `listed on ${b.name}`);
  }
  return { status: "unconfirmed", url: e.ad?.url ?? null, title: null, location: null, reason: "no employer job board or ad confirms it" };
}

export interface OpenRole {
  title: string;
  location: string | null;
  /** Link to the ad, when known. */
  url: string | null;
  confirmed: boolean;
}

/** The finance/ops role to show for one company: a confirmed one first, then the newest. Closed roles never. */
export function pickOpenRole(posts: readonly { summary: string; date: string; detail: unknown; evidenceUrl: string | null }[]): OpenRole | null {
  const open = posts
    .map((p) => ({ p, check: roleCheckOf(p.detail), family: jobSignals([openRoleTitle(p.summary)]) }))
    .filter(({ check, family }) => check?.status !== "gone" && (family.finance || family.ops))
    .sort((a, b) => Number(b.check?.status === "live") - Number(a.check?.status === "live") || b.p.date.localeCompare(a.p.date));
  const top = open[0];
  if (!top) return null;
  return { title: top.check?.title ?? openRoleTitle(top.p.summary), location: top.check?.location ?? null, url: top.p.evidenceUrl, confirmed: top.check?.status === "live" };
}
