// Spec §8: finance and ops leader detection from job titles. Pure; the sources (Apollo people
// search, X-ray results) only supply titles and a profile count.
import type { JobSignals } from "./evaluate";
import type { CheckKind, CheckResult } from "./vocab";

export const norm = (t: string) => ` ${t.toLowerCase().replace(/[^a-z0-9àâçéèêëîïôûùüÿäöß&]+/g, " ").replace(/\s+/g, " ").trim()} `;

const FINANCE_LEADER = [
  " cfo ",
  " chief financial officer ",
  " vp finance ",
  " vp of finance ",
  " vice president finance ",
  " vice president of finance ",
  " head of finance ",
  " finance director ",
  " director of finance ",
  " director finance ",
  " finanzchef ",
  " leiter finanzen ",
  " leiterin finanzen ",
  " head of finance & operations ",
  " directeur financier ",
  " directrice financière ",
  " responsable financier ",
  " responsable financière ",
];

const OPS_LEADER = [
  " coo ",
  " chief operating officer ",
  " head of operations ",
  " vp operations ",
  " vp of operations ",
  " vice president operations ",
  " leiter operations ",
  " leiterin operations ",
  " directeur des opérations ",
  " directrice des opérations ",
];

/** Recorded, never excluding (spec §8). */
const FINANCE_STAFF = [" controller ", " finance manager ", " accountant ", " office manager ", " buchhalter ", " buchhalterin ", " comptable "];

const FORMER = /^\s*(former|ex|previously|retired)\b/;

const matches = (title: string, list: readonly string[]) => {
  const t = norm(title);
  return !FORMER.test(t) && list.some((p) => t.includes(p));
};

export const isLeaderTitle = (title: string, kind: CheckKind) => matches(title, kind === "finance" ? FINANCE_LEADER : OPS_LEADER);
/** Spec §3 role signals from posted job titles. */
export function jobSignals(titles: readonly string[]): JobSignals {
  const any = (re: RegExp) => titles.some((t) => re.test(t));
  return {
    finance: any(/\b(cfo|finance|financial|finanz\w*|controller|accounting|fp&a)\b/i),
    ops: any(/\b(coo|operations|ops|chief of staff|bizops|business operations)\b/i),
    engineering: any(/\b(engineer|developer|ml|machine learning|ai|data scientist)\b/i),
    founding: any(/\bfounding\b/i),
  };
}

export const isFinanceStaffTitle = (title: string) => matches(title, FINANCE_STAFF);
export const isFounderTitle = (title: string) => /\b(founder|co-?founder|ceo|chief executive)\b/i.test(title) && !FORMER.test(norm(title));

export interface CheckOutcome {
  result: CheckResult;
  matchingTitles: string[];
}

/**
 * `profileCount` is how many people the source knows at the company (not just the titles
 * returned). Below `minProfiles` an empty result is `no_coverage`, never `none_found`.
 */
export function evaluateTitles(titles: readonly string[], profileCount: number, kind: CheckKind, minProfiles: number): CheckOutcome {
  const leaders = titles.filter((t) => isLeaderTitle(t, kind));
  if (leaders.length) return { result: "leader_found", matchingTitles: leaders };
  const staff = kind === "finance" ? titles.filter(isFinanceStaffTitle) : [];
  if (profileCount < minProfiles) return { result: "no_coverage", matchingTitles: staff };
  if (staff.length) return { result: "partial", matchingTitles: staff };
  return { result: "none_found", matchingTitles: [] };
}
