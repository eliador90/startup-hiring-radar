import { describe, expect, it } from "vitest";
import { exampleProfile, loadConfig } from "../config";
import { canonicalUid, liRegistersInText, nameStem, normalizeDomain, parseStage, toChf, uidsInText } from "./basics";
import { equityRounds, evaluate, parseEmployeeRange, remoteSignalMatters, runwayMonthsLeft, type CompanyFacts } from "./evaluate";
import { cantonOf } from "./places";
import { evaluateTitles, isLeaderTitle } from "./titles";

// The committed example profile: tests never depend on a private one.
const loaded = loadConfig(exampleProfile());
const cfg = loaded.radar;
const ASOF = "2026-11-01";

const base = (over: Partial<CompanyFacts> = {}): CompanyFacts => ({
  country: "CH",
  canton: "BE",
  sector: "fintech",
  manual: false,
  rounds: [{ date: "2026-09-01", amountChf: 4_000_000, stage: "seed", source: "funding_tech_eu" }],
  headcount: 12,
  enriched: true,
  financeCheck: "none_found",
  opsCheck: "none_found",
  xrayDone: false,
  treasuryComplexity: false,
  remoteFirst: false,
  remoteChecked: false,
  warmPath: false,
  jobs: null,
  outreachStatus: "",
  doNotContact: false,
  matchConfidence: "high",
  excluded: false,
  ventureStyle: true,
  hasUid: true,
  headcountRange: null,
  companyStatus: null,
  ...over,
});

describe("config", () => {
  it("merges the profile over the defaults: objects by key, lists replaced", () => {
    const bare = loadConfig({});
    expect(bare.radar.regions.countries.DE?.mode).toBe("off"); // generic default
    expect(bare.radar.regions.localAreaCantons).toEqual([]);
    expect(bare.pitch.about).toBe("");
    expect(cfg.regions.countries.DE).toEqual({ mode: "remote", fundingTechEuName: "Germany" }); // name kept from defaults
    expect(cfg.regions.countries.CH?.mode).toBe("any");
    expect(cfg.scoring.domainEdgeSectors).toEqual(["healthtech", "medtech"]);
    expect(() => loadConfig({ radar: { regions: { countries: { CH: { mode: "maybe" } } } } })).toThrow();
  });
});

describe("basics", () => {
  it("parses stages", () => {
    expect(parseStage("Pre-Seed")).toBe("pre_seed");
    expect(parseStage("Seed extension")).toBe("seed");
    expect(parseStage("Series A")).toBe("series_a");
    expect(parseStage("Series D")).toBe("series_c_plus");
    expect(parseStage("Debt")).toBe("debt");
    expect(parseStage("Grant")).toBe("grant");
    expect(parseStage("funding round")).toBe("other");
    expect(parseStage(null)).toBe("unknown");
  });
  it("normalizes names, domains and UIDs", () => {
    expect(nameStem("Orion Bio AG")).toBe("orion bio");
    expect(nameStem("Zürich Robotics GmbH")).toBe("zuerich robotics");
    expect(nameStem("Société Générale Sàrl")).toBe("societe generale");
    expect(normalizeDomain("https://www.Orion.example/en/")).toBe("orion.example");
    expect(normalizeDomain("orion.example")).toBe("orion.example");
    expect(normalizeDomain("not a domain")).toBeNull();
    expect(canonicalUid("CHE-123.456.789")).toBe("CHE123456789");
    expect(uidsInText("UID: CHE‑123.456.789 MWST CHE-123.456.789 MWST, other CHE 987 654 321")).toEqual(["CHE123456789", "CHE987654321"]);
    expect(liRegistersInText("Handelsregister FL-0002.123.456-7")).toEqual(["FL-0002.123.456-7"]);
  });
  it("converts to CHF at configured rates", () => {
    expect(toChf(1_000_000, "EUR", { EUR: 0.94 })).toBe(940_000);
    expect(toChf(1_000_000, "JPY", { EUR: 0.94 })).toBeNull();
  });
  it("maps cities to cantons", () => {
    expect(cantonOf("Zurich")).toBe("ZH");
    expect(cantonOf("Zürich")).toBe("ZH");
    expect(cantonOf("Lausanne")).toBe("VD");
    expect(cantonOf("Baden-Dättwil")).toBe("AG");
    expect(cantonOf("Atlantis")).toBeNull();
  });
});

describe("titles (spec §8)", () => {
  it("matches leaders, not former or staff", () => {
    expect(isLeaderTitle("CFO & Co-Founder", "finance")).toBe(true);
    expect(isLeaderTitle("VP, Finance", "finance")).toBe(true);
    expect(isLeaderTitle("Leiterin Finanzen", "finance")).toBe(true);
    expect(isLeaderTitle("Former CFO", "finance")).toBe(false);
    expect(isLeaderTitle("Finance Manager", "finance")).toBe(false);
    expect(isLeaderTitle("COO", "ops")).toBe(true);
    expect(isLeaderTitle("Cooperation Manager", "ops")).toBe(false);
  });
  it("never reads thin coverage as none_found", () => {
    expect(evaluateTitles(["CEO", "CTO"], 2, "finance", 3).result).toBe("no_coverage");
    expect(evaluateTitles(["CEO", "CTO", "Engineer"], 8, "finance", 3).result).toBe("none_found");
    expect(evaluateTitles(["CEO", "Finance Manager", "Engineer"], 8, "finance", 3)).toEqual({ result: "partial", matchingTitles: ["Finance Manager"] });
    expect(evaluateTitles(["Chief Financial Officer"], 1, "finance", 3).result).toBe("leader_found");
  });
});

describe("rounds and runway (spec §7)", () => {
  it("merges the gazette entry and the announcement of one round", () => {
    const merged = equityRounds([
      { date: "2026-06-10", amountChf: null, stage: "unknown", source: "kapitalradar" },
      { date: "2026-05-20", amountChf: 3_000_000, stage: "seed", source: "funding_tech_eu" },
      { date: "2024-01-10", amountChf: 1_000_000, stage: "pre_seed", source: "funding_tech_eu" },
      { date: "2026-03-01", amountChf: 200_000, stage: "grant", source: "funding_tech_eu" },
    ]);
    expect(merged).toEqual([
      { date: "2026-05-20", amountChf: 3_000_000, stage: "seed", source: "funding_tech_eu" },
      { date: "2024-01-10", amountChf: 1_000_000, stage: "pre_seed", source: "funding_tech_eu" },
    ]);
  });
  it("estimates remaining runway with stage defaults and the previous round", () => {
    // 4M / (10 × 15k) = 26.7 months, minus 3 months elapsed
    expect(runwayMonthsLeft([{ date: "2026-08-01", amountChf: 4_000_000, stage: "seed", source: "manual" }], 10, ASOF, cfg.runway).monthsLeft).toBeCloseTo(23.6, 0);
    const est = runwayMonthsLeft([{ date: "2026-08-01", amountChf: null, stage: "seed", source: "kapitalradar" }], 10, ASOF, cfg.runway);
    expect(est.estimated).toBe(true);
    const withPrev = runwayMonthsLeft(
      [
        { date: "2026-08-01", amountChf: 3_000_000, stage: "seed", source: "manual" },
        { date: "2025-08-01", amountChf: 2_000_000, stage: "pre_seed", source: "manual" },
      ],
      10,
      ASOF,
      cfg.runway,
    );
    expect(withPrev.monthsLeft).toBeCloseTo(4_000_000 / 150_000 - 3, 0);
    expect(runwayMonthsLeft([], 10, ASOF, cfg.runway).monthsLeft).toBeNull();
  });
});

describe("evaluate (spec §2, §3)", () => {
  it("qualifies a company that passes every filter", () => {
    const e = evaluate(base({ sector: "healthtech" }), ASOF, cfg);
    expect(e.state).toBe("qualified");
    expect(e.engagementFit).toEqual(["fractional"]);
    expect(evaluate(base({ headcount: 7 }), ASOF, cfg).engagementFit).toEqual(["fractional", "early"]);
    expect(e.compHint).toBe("stretch");
    expect(e.roleAngles).toEqual(["finance", "ops"]);
    expect(e.scoreParts).toMatchObject({ local_area: 1.5, fresh_round: 1, domain_edge: 1, verified_finance_gap: 1 });
  });
  it("keeps a company a candidate while checks are pending", () => {
    const e = evaluate(base({ headcount: null, enriched: false, financeCheck: null, opsCheck: null }), ASOF, cfg);
    expect(e.state).toBe("candidate");
    expect(e.flags).toContain("runway_unknown");
  });
  it("sends unknown amounts and thin coverage to watch", () => {
    expect(evaluate(base({ rounds: [{ date: "2026-09-01", amountChf: null, stage: "unknown", source: "kapitalradar" }] }), ASOF, cfg).state).toBe("watch");
    const thin = evaluate(base({ financeCheck: "no_coverage", xrayDone: true }), ASOF, cfg);
    expect(thin.state).toBe("watch");
    expect(thin.flags).toContain("finance_no_coverage");
    expect(evaluate(base({ financeCheck: "no_coverage", xrayDone: false }), ASOF, cfg).state).toBe("candidate");
  });
  it("watches small teams and 12–24 month old rounds, closes older ones", () => {
    expect(evaluate(base({ headcount: 3 }), ASOF, cfg).state).toBe("watch");
    const old = evaluate(base({ rounds: [{ date: "2025-06-01", amountChf: 10_000_000, stage: "seed", source: "manual" }] }), ASOF, cfg);
    expect(old.state).toBe("watch");
    const older = evaluate(base({ rounds: [{ date: "2024-06-01", amountChf: 10_000_000, stage: "seed", source: "manual" }] }), ASOF, cfg);
    expect([older.state, older.closeReason]).toEqual(["closed", "runway_low"]);
  });
  it("closes out-of-scope companies with a reason", () => {
    expect(evaluate(base({ sector: "insurance" }), ASOF, cfg).closeReason).toBe("out_of_scope");
    expect(evaluate(base({ country: "US" }), ASOF, cfg).closeReason).toBe("out_of_scope");
    expect(evaluate(base({ headcount: 120 }), ASOF, cfg).closeReason).toBe("out_of_scope");
    const lateB = evaluate(base({ rounds: [{ date: "2026-08-01", amountChf: 40_000_000, stage: "series_b", source: "manual" }], headcount: 50 }), ASOF, cfg);
    expect(lateB.closeReason).toBe("out_of_scope");
    expect(evaluate(base({ financeCheck: "leader_found" }), ASOF, cfg).closeReason).toBe("finance_leader_hired");
    const mislabeled = base({
      rounds: [
        { date: "2026-09-01", amountChf: 9_000_000, stage: "series_a", source: "funding_tech_eu" },
        { date: "2023-09-01", amountChf: 60_000_000, stage: "series_c_plus", source: "funding_tech_eu" },
      ],
    });
    expect(evaluate(mislabeled, ASOF, cfg).flags).toContain("stage_too_late");
  });
  it("lets human states win, except a finance hire closes a merely contacted company", () => {
    expect(evaluate(base({ outreachStatus: "contacted" }), ASOF, cfg).state).toBe("contacted");
    expect(evaluate(base({ outreachStatus: "in_conversation", financeCheck: "leader_found" }), ASOF, cfg).state).toBe("in_conversation");
    expect(evaluate(base({ outreachStatus: "contacted", financeCheck: "leader_found" }), ASOF, cfg).closeReason).toBe("finance_leader_hired");
    expect(evaluate(base({ doNotContact: true, outreachStatus: "in_conversation" }), ASOF, cfg).closeReason).toBe("do_not_contact");
    expect(evaluate(base({ excluded: true, manual: true }), ASOF, cfg)).toMatchObject({ state: "closed", closeReason: "out_of_scope" });
    expect(evaluate(base({ excluded: true, outreachStatus: "contacted" }), ASOF, cfg).state).toBe("contacted");
  });
  it("never auto-closes manual adds; failures become flags", () => {
    const e = evaluate(base({ manual: true, sector: "insurance", headcount: 200 }), ASOF, cfg);
    expect(e.state).toBe("watch");
    expect(e.flags).toEqual(expect.arrayContaining(["fails_sector", "fails_team"]));
  });
  it("re-activates on a new round (state is derived, not stored)", () => {
    const stale = base({ rounds: [{ date: "2024-01-01", amountChf: 3_000_000, stage: "seed", source: "manual" }] });
    expect(evaluate(stale, ASOF, cfg).state).toBe("closed");
    const fresh = { ...stale, rounds: [...stale.rounds, { date: "2026-10-01", amountChf: 5_000_000, stage: "series_a" as const, source: "funding_tech_eu" as const }] };
    expect(evaluate(fresh, ASOF, cfg).state).toBe("qualified");
  });
  it("applies each country's mode: any, remote, off", () => {
    const de = (over: Partial<CompanyFacts>) => evaluate(base({ country: "DE", canton: null, ...over }), ASOF, cfg);
    expect(cfg.regions.countries.DE?.mode).toBe("remote");
    expect(de({ remoteChecked: false }).state).toBe("candidate"); // not looked yet
    expect([de({ remoteChecked: true }).closeReason, de({ remoteChecked: true }).flags]).toEqual(["out_of_scope", expect.arrayContaining(["not_remote_first"])]);
    expect(de({ remoteChecked: true, remoteFirst: true }).state).toBe("qualified");
    expect(evaluate(base({ remoteChecked: true }), ASOF, cfg).state).toBe("qualified"); // CH is "any"
    expect(evaluate(base({ country: "FR", canton: null }), ASOF, cfg).flags).toContain("country_not_covered"); // unlisted = off
    // Someone abroad: Switzerland remote-only, Austria on-site fine, Germany switched off.
    const other = { ...cfg, regions: { ...cfg.regions, countries: { CH: { mode: "remote" as const, fundingTechEuName: "Switzerland" }, AT: { mode: "any" as const, fundingTechEuName: "Austria" }, DE: { mode: "off" as const, fundingTechEuName: "Germany" } } } };
    expect(evaluate(base({ remoteChecked: true }), ASOF, other).flags).toContain("not_remote_first");
    expect(evaluate(base({ remoteChecked: true, remoteFirst: true }), ASOF, other).state).toBe("qualified");
    expect(evaluate(base({ country: "AT", canton: null, remoteChecked: true }), ASOF, other).state).toBe("qualified");
    expect(evaluate(base({ country: "DE", canton: null, remoteFirst: true }), ASOF, other).flags).toContain("country_not_covered");
  });
  it("keeps remote-or-local sectors only with a remote signal or a local-area HQ", () => {
    expect(cfg.filters.remoteOrLocalSectors).toEqual(["consumer"]);
    expect(evaluate(base({ sector: "consumer", canton: "BE" }), ASOF, cfg).state).toBe("qualified"); // local area
    expect(evaluate(base({ sector: "consumer", canton: "VD", remoteChecked: false }), ASOF, cfg).state).toBe("candidate"); // not looked yet
    expect(evaluate(base({ sector: "consumer", canton: "VD", remoteChecked: true }), ASOF, cfg).flags).toContain("sector_needs_remote_or_local");
    expect(evaluate(base({ sector: "consumer", canton: "VD", remoteChecked: true, remoteFirst: true }), ASOF, cfg).state).toBe("qualified");
    expect(evaluate(base({ sector: "other", canton: "ZH" }), ASOF, cfg).flags).toContain("sector_not_in_scope");
    expect(remoteSignalMatters({ country: "CH", sector: "consumer", canton: "GE" }, cfg)).toBe(true);
    expect(remoteSignalMatters({ country: "CH", sector: "consumer", canton: "BE" }, cfg)).toBe(false);
    expect(remoteSignalMatters({ country: "CH", sector: "fintech", canton: "GE" }, cfg)).toBe(false);
  });
  it("tags remote-first companies abroad and full-time fit", () => {
    const e = evaluate(base({ country: "DE", canton: null, headcount: 25, remoteFirst: true, remoteChecked: true, rounds: [{ date: "2026-09-01", amountChf: 9_000_000, stage: "series_a", source: "funding_tech_eu" }] }), ASOF, cfg);
    expect(e.state).toBe("qualified");
    expect(e.flags).toContain("remote_first");
    expect(e.engagementFit).toContain("full_time");
    expect(e.compHint).toBe("likely_ok");
    expect(e.scoreParts.local_area).toBeUndefined();
  });
  it("uses a database's employee range and status while the headcount is unknown", () => {
    expect(parseEmployeeRange("c_00011_00050")).toEqual([11, 50]);
    expect(parseEmployeeRange("c_10001_max")).toEqual([10001, Infinity]);
    const noHc = { headcount: null, enriched: false };
    expect(evaluate(base({ ...noHc, headcountRange: [101, 250] }), ASOF, cfg).flags).toContain("team_too_large");
    expect(evaluate(base({ ...noHc, headcountRange: [11, 50] }), ASOF, cfg).filters.team).toBe("pass");
    expect(evaluate(base({ ...noHc, headcountRange: [51, 100] }), ASOF, cfg).filters.team).toBe("unknown"); // straddles 60
    expect(evaluate(base({ headcount: 20, headcountRange: [101, 250] }), ASOF, cfg).filters.team).toBe("pass"); // exact count wins
    expect(evaluate(base({ companyStatus: "was_acquired" }), ASOF, cfg)).toMatchObject({ state: "closed", flags: expect.arrayContaining(["acquired"]) });
  });
  it("gives comp hints from the table", () => {
    expect(evaluate(base({ rounds: [{ date: "2026-09-01", amountChf: 1_500_000, stage: "pre_seed", source: "manual" }], headcount: 6 }), ASOF, cfg).compHint).toBe("unlikely_full_time");
    expect(evaluate(base({ headcount: null, enriched: false }), ASOF, cfg).compHint).toBe("unknown");
  });
});
