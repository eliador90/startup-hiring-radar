// Frozen vocabulary shared by schema, pipeline and sheet (one definition per concept). The DB
// stores these as text; zod validates at the edges.

export const LIFECYCLE_STATES = ["candidate", "qualified", "watch", "contacted", "in_conversation", "closed"] as const;
export type LifecycleState = (typeof LIFECYCLE_STATES)[number];

export const CLOSE_REASONS = ["finance_leader_hired", "runway_low", "out_of_scope", "not_interested", "do_not_contact"] as const;
export type CloseReason = (typeof CLOSE_REASONS)[number];

/** Per-country coverage (config regions.countries): on-site fine, remote-first only, or not covered. */
export const COUNTRY_MODES = ["any", "remote", "off"] as const;
export type CountryMode = (typeof COUNTRY_MODES)[number];

export const SECTORS = [
  "web3",
  "fintech",
  "ai",
  "deeptech",
  "saas",
  "robotics",
  "biotech",
  "longevity",
  "healthtech",
  "medtech",
  "consumer",
  "food",
  "banking",
  "insurance",
  "other",
] as const;
export type Sector = (typeof SECTORS)[number];

export const STAGES = ["pre_seed", "seed", "series_a", "series_b", "series_c_plus", "growth", "debt", "grant", "other", "unknown"] as const;
export type Stage = (typeof STAGES)[number];

/** Rounds that bring equity in; debt and grants are recorded but never count as "the last round". */
export const EQUITY_STAGES: readonly Stage[] = ["pre_seed", "seed", "series_a", "series_b", "series_c_plus", "growth", "other", "unknown"];

/** startupticker confirmations arrive through Kapitalradar but are their own evidence. */
export const SOURCES = ["kapitalradar", "startupticker", "funding_tech_eu", "manual"] as const;
export type Source = (typeof SOURCES)[number];

export const SIGNAL_TYPES = [
  "new_company",
  "capital_increase",
  "round_announced",
  "finance_leader_found",
  "ops_leader_found",
  "job_posting",
  "headcount_change",
  "state_changed",
  "outreach_status_changed",
] as const;
export type SignalType = (typeof SIGNAL_TYPES)[number];

export const CHECK_KINDS = ["finance", "ops"] as const;
export type CheckKind = (typeof CHECK_KINDS)[number];

/** Spec §8: `no_coverage` means unknown, never "no CFO". */
export const CHECK_RESULTS = ["none_found", "no_coverage", "leader_found", "partial"] as const;
export type CheckResult = (typeof CHECK_RESULTS)[number];

export const ENGAGEMENT_FITS = ["full_time", "fractional", "early"] as const;
export type EngagementFit = (typeof ENGAGEMENT_FITS)[number];

export const COMP_HINTS = ["likely_ok", "stretch", "unlikely_full_time", "unknown"] as const;
export type CompHint = (typeof COMP_HINTS)[number];

export const ROLE_ANGLES = ["finance", "ops", "ai_builder"] as const;
export type RoleAngle = (typeof ROLE_ANGLES)[number];

export const MATCH_CONFIDENCES = ["high", "low"] as const;
export type MatchConfidence = (typeof MATCH_CONFIDENCES)[number];

/** Human-owned, set in the Sheet. Empty means not contacted yet. */
export const OUTREACH_STATUSES = ["", "contacted", "replied", "call", "in_conversation", "not_interested"] as const;
export type OutreachStatus = (typeof OUTREACH_STATUSES)[number];

export const RUN_KINDS = ["daily", "weekly", "monthly", "backfill"] as const;
export type RunKind = (typeof RUN_KINDS)[number];

/** Spec §3 hard filters, each evaluated to pass | fail | unknown. */
export const FILTERS = ["hq", "stage", "last_round", "round_size", "runway", "sector", "team", "finance_leader"] as const;
export type FilterName = (typeof FILTERS)[number];
export type FilterOutcome = "pass" | "fail" | "unknown";
