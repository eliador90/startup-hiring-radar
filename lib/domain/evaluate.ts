// Spec §2/§3/§7: hard filters, lifecycle state, runway, engagement fit, comp hint, role angles
// and score, derived from a company's facts in one pure function. The state is re-derived every
// run, so a new round re-activates a watch or runway_low company without special cases; only
// the human states (outreach status, do-not-contact) persist on their own.
import { countryMode, type RadarConfig } from "../config";
import { monthsBetween, stageRank, topStage } from "./basics";
import {
  EQUITY_STAGES,
  type CheckResult,
  type CloseReason,
  type CompHint,
  type EngagementFit,
  type FilterName,
  type FilterOutcome,
  type LifecycleState,
  type MatchConfidence,
  type OutreachStatus,
  type RoleAngle,
  type Sector,
  type Source,
  type Stage,
} from "./vocab";

export interface RoundFact {
  date: string;
  amountChf: number | null;
  stage: Stage;
  source: Source;
}

export interface JobSignals {
  finance: boolean;
  ops: boolean;
  engineering: boolean;
  founding: boolean;
}

export interface CompanyFacts {
  country: string | null;
  canton: string | null;
  sector: Sector | null;
  manual: boolean;
  rounds: readonly RoundFact[];
  headcount: number | null;
  /** Paid enrichment was attempted (so an unknown headcount stays unknown). */
  enriched: boolean;
  /** null = not checked yet. */
  financeCheck: CheckResult | null;
  opsCheck: CheckResult | null;
  /** The X-ray fallback ran after a no_coverage result. */
  xrayDone: boolean;
  treasuryComplexity: boolean;
  /** Remote-first signal from the classifier or the company's website/careers pages. */
  remoteFirst: boolean;
  /** The website remote check ran (so a missing signal is a real "no", not "not looked yet"). */
  remoteChecked: boolean;
  warmPath: boolean;
  /** null = job postings not checked. */
  jobs: JobSignals | null;
  outreachStatus: OutreachStatus;
  doNotContact: boolean;
  matchConfidence: MatchConfidence;
  /** An "exclude" fix from the Sheet. */
  excluded: boolean;
  /** The classifier's view: a venture-style startup, not a holding, agency or fund. */
  ventureStyle: boolean;
  /** A Swiss register UID is known (CH companies only). */
  hasUid: boolean;
  /** Employee range from a database (Crunchbase), used while the exact headcount is unknown. */
  headcountRange: readonly [number, number] | null;
  /** Operating status from a database: "was_acquired" and "closed" close the company. */
  companyStatus: string | null;
}

/** HQ in the configured local area (regions.localAreaCantons). */
export const isLocalArea = (canton: string | null, cfg: RadarConfig) => canton !== null && cfg.regions.localAreaCantons.includes(canton);

/** A remote-first signal would change this company's outcome: a "remote" country, or a remote-or-local sector outside the local area. */
export const remoteSignalMatters = (c: { country: string | null; sector: string | null; canton: string | null }, cfg: RadarConfig) =>
  countryMode(cfg, c.country) === "remote" || (c.sector !== null && (cfg.filters.remoteOrLocalSectors as readonly string[]).includes(c.sector) && !isLocalArea(c.canton, cfg));

/** "c_00011_00050" or "11-50" → [11, 50]; "c_10001_max" → [10001, Infinity]. */
export function parseEmployeeRange(s: string | null | undefined): [number, number] | null {
  const m = /(\d+)\D+(\d+|max)/i.exec(s ?? "");
  return m ? [Number(m[1]), m[2]!.toLowerCase() === "max" ? Infinity : Number(m[2])] : null;
}

export interface Evaluation {
  state: LifecycleState;
  closeReason: CloseReason | null;
  flags: string[];
  filters: Record<FilterName, FilterOutcome>;
  totalRaisedChf: number | null;
  runwayMonthsLeft: number | null;
  engagementFit: EngagementFit[];
  compHint: CompHint;
  roleAngles: RoleAngle[];
  score: number;
  scoreParts: Record<string, number>;
}

type Failure = { filter: FilterName; close: CloseReason | null };

/** Rounds of one financing seen by several sources (capital increase + announcement) within this window. */
const SAME_ROUND_DAYS = 120;

/**
 * Equity rounds, newest first, with duplicates across sources merged: the cluster takes the
 * announced (non-Kapitalradar) date when there is one, the largest known amount and the most
 * specific stage.
 */
export function equityRounds(rounds: readonly RoundFact[]): RoundFact[] {
  const sorted = rounds.filter((r) => EQUITY_STAGES.includes(r.stage)).sort((a, b) => b.date.localeCompare(a.date));
  const clusters: RoundFact[][] = [];
  for (const r of sorted) {
    const c = clusters.at(-1);
    if (c && Math.abs(monthsBetween(r.date, c[0]!.date)) * 30.44 <= SAME_ROUND_DAYS) c.push(r);
    else clusters.push([r]);
  }
  return clusters.map((c) => {
    const announced = c.find((r) => r.source !== "kapitalradar");
    const amounts = c.map((r) => r.amountChf).filter((a): a is number => a !== null);
    const stage = topStage(c.map((r) => r.stage));
    return { date: (announced ?? c[0]!).date, amountChf: amounts.length ? Math.max(...amounts) : null, stage, source: (announced ?? c[0]!).source };
  });
}

/** Spec §7: latest round (or stage default) plus a share of the previous one, over burn. */
export function runwayMonthsLeft(rounds: readonly RoundFact[], headcount: number | null, asOf: string, cfg: RadarConfig["runway"]): { monthsLeft: number | null; estimated: boolean } {
  const [last, prev] = rounds;
  if (!last || headcount === null || headcount <= 0) return { monthsLeft: null, estimated: false };
  const stageDefault = (s: Stage) => (s === "pre_seed" || s === "seed" || s === "series_a" ? cfg.stageDefaultsChf[s] : null);
  const lastAmount = last.amountChf ?? stageDefault(last.stage);
  if (lastAmount === null) return { monthsLeft: null, estimated: false };
  let estimated = last.amountChf === null;
  let money = lastAmount;
  if (prev && monthsBetween(prev.date, last.date) <= cfg.previousRoundWithinMonths) {
    const prevAmount = prev.amountChf ?? stageDefault(prev.stage);
    if (prevAmount !== null) {
      money += cfg.previousRoundWeight * prevAmount;
      estimated ||= prev.amountChf === null;
    }
  }
  const runway = money / (headcount * cfg.monthlyCostPerFteChf);
  return { monthsLeft: Math.round((runway - monthsBetween(last.date, asOf)) * 10) / 10, estimated };
}

export function evaluate(f: CompanyFacts, asOf: string, cfg: RadarConfig): Evaluation {
  const flags: string[] = [];
  const filters = {} as Record<FilterName, FilterOutcome>;
  const failures: Failure[] = [];
  const fail = (filter: FilterName, close: CloseReason | null, flag?: string) => {
    filters[filter] = "fail";
    failures.push({ filter, close });
    if (flag) flags.push(flag);
  };
  const fc = cfg.filters;

  // HQ: per-country mode (config regions.countries). "remote" countries need a remote-first team.
  const mode = countryMode(cfg, f.country);
  if (f.country === null) filters.hq = "unknown";
  else if (mode === "any" || (mode === "remote" && f.remoteFirst)) filters.hq = "pass";
  else if (mode === "remote" && !f.remoteChecked) filters.hq = "unknown";
  else if (mode === "remote") fail("hq", "out_of_scope", "not_remote_first");
  else fail("hq", "out_of_scope", "country_not_covered");
  if (f.remoteFirst) flags.push("remote_first");
  if (f.jobs?.finance || f.jobs?.ops) flags.push("leadership_role_posted");

  // Sector
  if (f.sector === null) {
    filters.sector = "unknown";
    flags.push("sector_unknown");
  } else if (fc.excludedSectors.includes(f.sector)) fail("sector", "out_of_scope", "excluded_sector");
  else if (fc.inScopeSectors.includes(f.sector)) filters.sector = "pass";
  else if (fc.remoteOrLocalSectors.includes(f.sector)) {
    // In scope only with a remote-first team or a local-area HQ (config filters.remoteOrLocalSectors).
    if (f.remoteFirst || isLocalArea(f.canton, cfg)) filters.sector = "pass";
    else if (!f.remoteChecked) filters.sector = "unknown";
    else fail("sector", "out_of_scope", "sector_needs_remote_or_local");
  } else fail("sector", "out_of_scope", "sector_not_in_scope");

  // Rounds
  const rounds = equityRounds(f.rounds);
  const last = rounds[0] ?? null;
  const known = rounds.map((r) => r.amountChf).filter((a): a is number => a !== null);
  const totalRaisedChf = known.length ? known.reduce((a, b) => a + b, 0) : null;
  if (known.length && known.length < rounds.length) flags.push("total_is_lower_bound");

  if (!last) {
    fail("last_round", "out_of_scope", "no_equity_round");
    filters.round_size = "unknown";
    filters.stage = "unknown";
  } else {
    const age = monthsBetween(last.date, asOf);
    if (age <= fc.lastRoundMaxMonths) filters.last_round = "pass";
    else if (age <= fc.watchRoundMaxMonths) fail("last_round", null, "round_12_24_months");
    else fail("last_round", "runway_low", "round_older_than_24_months");

    if (last.amountChf === null) {
      filters.round_size = "unknown";
      flags.push("amount_unknown");
    } else if (last.amountChf < fc.minRoundChf) fail("round_size", "out_of_scope", "round_below_minimum");
    else filters.round_size = "pass";

    // The highest stage ever reached: sources mislabel single rounds ("Series A" after a Series C).
    const top = topStage(rounds.map((r) => r.stage));
    if (top === "series_c_plus" || top === "growth") fail("stage", "out_of_scope", "stage_too_late");
    else if (top === "series_b" && (totalRaisedChf ?? 0) >= fc.seriesBMaxTotalChf) fail("stage", "out_of_scope", "series_b_over_cap");
    else {
      filters.stage = "pass";
      if (last.stage === "unknown" || last.stage === "other") flags.push("stage_unknown");
    }
  }

  // Company status (acquired or closed companies are not startups to approach)
  if (f.companyStatus === "was_acquired") fail("hq", "out_of_scope", "acquired");
  else if (f.companyStatus === "closed") fail("hq", "out_of_scope", "company_closed");

  // Team: the exact headcount, else a range when it lies wholly inside or outside the band.
  const range = f.headcount === null ? f.headcountRange : null;
  if (f.headcount !== null) {
    if (f.headcount < fc.team.min) fail("team", null, "team_too_small");
    else if (f.headcount > fc.team.max) fail("team", "out_of_scope", "team_too_large");
    else filters.team = "pass";
  } else if (range && range[0] > fc.team.max) fail("team", "out_of_scope", "team_too_large");
  else if (range && range[1] < fc.team.min) fail("team", null, "team_too_small");
  else if (range && range[0] >= fc.team.min && range[1] <= fc.team.max) filters.team = "pass";
  else filters.team = "unknown";

  // Runway
  const runway = runwayMonthsLeft(rounds, f.headcount, asOf, cfg.runway);
  if (runway.estimated) flags.push("amount_estimated");
  if (runway.monthsLeft === null) {
    filters.runway = "unknown";
    flags.push("runway_unknown");
  } else if (runway.monthsLeft < fc.minRunwayMonths) fail("runway", "runway_low", "runway_low");
  else filters.runway = "pass";

  // Finance leader
  if (f.financeCheck === "leader_found") fail("finance_leader", "finance_leader_hired");
  else if (f.financeCheck === "none_found" || f.financeCheck === "partial") filters.finance_leader = "pass";
  else {
    filters.finance_leader = "unknown";
    if (f.financeCheck === "no_coverage") flags.push("finance_no_coverage");
  }
  if (f.opsCheck === "no_coverage") flags.push("ops_no_coverage");
  if (f.matchConfidence === "low") flags.push("low_confidence_match");
  if (!f.ventureStyle) flags.push("not_venture_style");
  if (f.country === "CH" && !f.hasUid) flags.push("no_uid");
  if (f.excluded) flags.push("excluded_by_fix");
  if (f.manual) for (const x of failures) flags.push(`fails_${x.filter}`);

  // ---- lifecycle ---------------------------------------------------------------------------
  const resolvableByChecks =
    ((filters.team === "unknown" || filters.runway === "unknown") && !f.enriched) ||
    (filters.finance_leader === "unknown" && (f.financeCheck === null || (f.financeCheck === "no_coverage" && !f.xrayDone)));
  const pendingClassification = filters.sector === "unknown" || filters.hq === "unknown";
  const unknowns = Object.values(filters).includes("unknown");
  const closing = failures.find((x) => x.close === "finance_leader_hired") ?? failures.find((x) => x.close === "out_of_scope") ?? failures.find((x) => x.close);

  let state: LifecycleState;
  let closeReason: CloseReason | null = null;
  const human = f.outreachStatus;
  if (f.doNotContact) [state, closeReason] = ["closed", "do_not_contact"];
  else if (human === "not_interested") [state, closeReason] = ["closed", "not_interested"];
  else if (human === "in_conversation") state = "in_conversation";
  else if (f.financeCheck === "leader_found" && !f.manual) [state, closeReason] = ["closed", "finance_leader_hired"];
  else if (human === "contacted" || human === "replied" || human === "call") state = "contacted";
  else if (f.excluded) [state, closeReason] = ["closed", "out_of_scope"]; // an explicit fix closes manual adds too
  else if (closing && !f.manual) [state, closeReason] = ["closed", closing.close];
  else if (failures.length) state = "watch";
  else if (filters.round_size === "unknown") state = "watch"; // spec §3: unknown amount → watch
  else if (unknowns && (resolvableByChecks || pendingClassification)) state = "candidate";
  else if (unknowns) state = "watch";
  else state = "qualified";

  // ---- information-only tags (never filter, never lower the score) -------------------------
  const team = f.headcount;
  const teamIn = (lo: number, hi: number) => team === null || (team >= lo && team <= hi);
  const ef = cfg.engagementFit;
  const seriesAOrLater = last !== null && stageRank(last.stage) >= stageRank("series_a");
  const raisedAtLeast = (chf: number) => (totalRaisedChf !== null && totalRaisedChf >= chf) || seriesAOrLater;
  const big = raisedAtLeast(ef.fullTime.minTotalChf);
  const engagementFit: EngagementFit[] = [];
  if (big && (team === null || team >= ef.fullTime.minTeam)) engagementFit.push("full_time");
  if ((totalRaisedChf ?? 0) >= ef.fractional.minTotalChf && teamIn(ef.fractional.team[0], ef.fractional.team[1])) engagementFit.push("fractional");
  if (last && (last.stage === "pre_seed" || last.stage === "seed") && (team === null || team < ef.early.maxTeam)) engagementFit.push("early");

  const ch = cfg.compHint;
  const bigComp = raisedAtLeast(ch.likelyOk.minTotalChf);
  let compHint: CompHint;
  if (totalRaisedChf !== null && totalRaisedChf < ch.stretchMinTotalChf && !bigComp) compHint = "unlikely_full_time";
  else if (team === null || (totalRaisedChf === null && !bigComp)) compHint = "unknown";
  else if (bigComp && team >= ch.likelyOk.minTeam) compHint = "likely_ok";
  else compHint = "stretch";

  const roleAngles: RoleAngle[] = [];
  if (f.financeCheck !== "leader_found") roleAngles.push("finance");
  if (f.opsCheck !== "leader_found") roleAngles.push("ops");
  // Unchecked job postings don't block the AI-builder angle: it is a pitch hint, not a filter.
  if (f.sector === "ai" && (team === null || team < cfg.roleAngles.aiBuilderMaxTeam) && (f.jobs === null || f.jobs.engineering || f.jobs.founding)) roleAngles.push("ai_builder");

  // ---- score -------------------------------------------------------------------------------
  const s = cfg.scoring;
  const parts: Record<string, number> = {};
  if (f.treasuryComplexity) parts.treasury_complexity = s.treasuryComplexity;
  if (f.remoteFirst) parts.remote_first = s.remoteFirst;
  if (isLocalArea(f.canton, cfg)) parts.local_area = s.localArea;
  if (f.jobs && (f.jobs.finance || f.jobs.ops || f.jobs.founding)) parts.roles_posted = s.rolesPosted;
  if (f.warmPath) parts.warm_path = s.warmPath;
  if (last && monthsBetween(last.date, asOf) <= s.freshRoundMonths) parts.fresh_round = s.freshRound;
  if (f.sector && s.domainEdgeSectors.includes(f.sector)) parts.domain_edge = s.domainEdge;
  if (f.financeCheck === "none_found" || f.financeCheck === "partial") parts.verified_finance_gap = s.verifiedFinanceGap;
  const score = Object.values(parts).reduce((a, b) => a + b, 0);

  return {
    state,
    closeReason,
    flags: [...new Set(flags)],
    filters,
    totalRaisedChf,
    runwayMonthsLeft: runway.monthsLeft,
    engagementFit,
    compHint,
    roleAngles,
    score,
    scoreParts: parts,
  };
}
