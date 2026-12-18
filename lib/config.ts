// Tunable thresholds live in config/radar.json (generic defaults, committed) and the personal
// profile (config/profile.json, gitignored, or the RADAR_PROFILE secret in CI), which
// overrides any default. This module is their only reader. Validated once, so a typo in a
// threshold fails the run at start instead of silently filtering everything out.
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { COUNTRY_MODES, SECTORS, type CountryMode } from "./domain/vocab";

const root = fileURLToPath(new URL("..", import.meta.url));
const configPath = (file: string) => `${root}config/${file}`;
const readJson = (file: string): unknown => JSON.parse(readFileSync(configPath(file), "utf8"));

const sector = z.enum(SECTORS);
const iso2 = z.string().regex(/^[A-Z]{2}$/);

export const radarConfigSchema = z.object({
  note: z.string().optional(),
  regions: z.object({
    note: z.string().optional(),
    countries: z.record(iso2, z.object({ mode: z.enum(COUNTRY_MODES), fundingTechEuName: z.string().min(1) })).refine((c) => Object.values(c).some((x) => x.mode !== "off"), "at least one country must not be off"),
    localAreaCantons: z.array(z.string()),
  }),
  sources: z.object({
    minRoundEurForDetail: z.number().nonnegative(),
    backfillMonths: z.number().int().positive(),
    weeklyLookbackDays: z.number().int().positive(),
    kapitalradarLookbackDays: z.number().int().positive(),
    monthlyKapitalradarLookbackDays: z.number().int().positive(),
  }),
  filters: z.object({
    inScopeSectors: z.array(sector),
    /** Sectors in scope only with a remote-first signal or a local-area HQ (e.g. consumer, food). */
    remoteOrLocalSectors: z.array(sector),
    excludedSectors: z.array(sector),
    minRoundChf: z.number().nonnegative(),
    lastRoundMaxMonths: z.number().positive(),
    watchRoundMaxMonths: z.number().positive(),
    seriesBMaxTotalChf: z.number().positive(),
    minRunwayMonths: z.number().nonnegative(),
    team: z.object({ min: z.number().int(), max: z.number().int() }),
  }),
  runway: z.object({
    monthlyCostPerFteChf: z.number().positive(),
    stageDefaultsChf: z.object({ pre_seed: z.number(), seed: z.number(), series_a: z.number() }),
    previousRoundWeight: z.number().min(0).max(1),
    previousRoundWithinMonths: z.number().positive(),
  }),
  engagementFit: z.object({
    fullTime: z.object({ minTotalChf: z.number(), minTeam: z.number() }),
    fractional: z.object({ minTotalChf: z.number(), team: z.tuple([z.number(), z.number()]) }),
    early: z.object({ maxTeam: z.number() }),
  }),
  compHint: z.object({
    likelyOk: z.object({ minTotalChf: z.number(), minTeam: z.number() }),
    stretchMinTotalChf: z.number(),
  }),
  roleAngles: z.object({ aiBuilderMaxTeam: z.number() }),
  scoring: z.object({
    treasuryComplexity: z.number(),
    remoteFirst: z.number(),
    localArea: z.number(),
    rolesPosted: z.number(),
    warmPath: z.number(),
    freshRoundMonths: z.number(),
    freshRound: z.number(),
    domainEdgeSectors: z.array(sector),
    domainEdge: z.number(),
    verifiedFinanceGap: z.number(),
  }),
  checks: z.object({
    minProfilesForCoverage: z.number().int().positive(),
    monthlyRecheckAfterDays: z.number().int().positive(),
    remoteRecheckAfterDays: z.number().int().positive(),
    researchRecheckAfterDays: z.number().int().positive(),
    unconfirmedRoleMaxDays: z.number().int().positive(),
    roleClosureAlarmMin: z.number().int().positive(),
    roleClosureAlarmShare: z.number().positive().max(1),
  }),
  caps: z.object({
    apolloPaidCallsPerRun: z.number().int().nonnegative(),
    apolloPaidCallsPerMonth: z.number().int().nonnegative(),
    xrayQueriesPerRun: z.number().int().nonnegative(),
    remoteChecksPerRun: z.number().int().nonnegative(),
    researchPerRun: z.number().int().nonnegative(),
    roleChecksPerRun: z.number().int().nonnegative(),
    classificationsPerRun: z.number().int().nonnegative(),
  }),
  fxChfPer: z.record(z.string(), z.number().positive()),
});
export type RadarConfig = z.infer<typeof radarConfigSchema>;

const warmPathsSchema = z.object({ note: z.string().optional(), investors: z.array(z.string()), keywords: z.array(z.string()) });
export type WarmPaths = z.infer<typeof warmPathsSchema>;

const profileSchema = z.object({
  note: z.string().optional(),
  /** Who reads the drafted opener: their role and a short bio for the classifier prompt. */
  pitch: z.object({ role: z.string().min(1), about: z.string() }).optional(),
  /** Information only (spec §1): never used to filter or rank. */
  targets: z.unknown().optional(),
  warmPaths: warmPathsSchema.optional(),
  /** Any part of config/radar.json. */
  radar: z.record(z.string(), z.unknown()).optional(),
});
export type Pitch = { role: string; about: string };

/** Objects merge key by key; lists and values replace. */
export function deepMerge(base: unknown, over: unknown): unknown {
  const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
  if (!isObj(base) || !isObj(over)) return over === undefined ? base : over;
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = deepMerge(base[k], v);
  return out;
}

export interface LoadedConfig {
  radar: RadarConfig;
  warm: WarmPaths;
  pitch: Pitch;
  /** Where the profile came from, for the run log. */
  profileSource: "RADAR_PROFILE" | "config/profile.json" | "none" | "given";
}

/** Defaults plus a profile: `profile` given (tests), else the env secret, else config/profile.json, else none. */
export function loadConfig(profile?: unknown): LoadedConfig {
  let source: LoadedConfig["profileSource"] = "given";
  let raw = profile;
  if (raw === undefined) {
    const env = process.env.RADAR_PROFILE?.trim();
    if (env) [raw, source] = [JSON.parse(env), "RADAR_PROFILE"];
    else if (existsSync(configPath("profile.json"))) [raw, source] = [readJson("profile.json"), "config/profile.json"];
    else [raw, source] = [{}, "none"];
  }
  const p = profileSchema.parse(raw);
  return {
    radar: radarConfigSchema.parse(deepMerge(readJson("radar.json"), p.radar ?? {})),
    warm: p.warmPaths ?? { investors: [], keywords: [] },
    pitch: p.pitch ?? { role: "a senior finance and operations leader", about: "" },
    profileSource: source,
  };
}

/** The committed template profile (tests use it so they never depend on a private profile). */
export const exampleProfile = (): unknown => readJson("profile.example.json");

/** How a country is covered; unlisted countries are off. */
export const countryMode = (cfg: RadarConfig, iso: string | null): CountryMode => (iso ? (cfg.regions.countries[iso]?.mode ?? "off") : "off");

/** Every country the pipeline collects (mode any or remote). */
export const coveredCountries = (cfg: RadarConfig) => Object.keys(cfg.regions.countries).filter((iso) => countryMode(cfg, iso) !== "off");

let cached: LoadedConfig | undefined;

export function config(): LoadedConfig {
  cached ??= loadConfig();
  return cached;
}
