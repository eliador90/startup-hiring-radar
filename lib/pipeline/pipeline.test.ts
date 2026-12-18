// Pure pieces of the pipeline plus one end-to-end pass on an in-memory PGlite database.
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { exampleProfile, loadConfig } from "../config";
import { findBoards, remoteFromEurope } from "../sources/jobboards";
import { remoteSignalInText } from "../sources/website";
import { headlineNamesCompany, isLinkedinProfile, parseLinkedinResult } from "../sources/xray";
import { zefixCanton } from "../sources/zefix";
import { renderPrompt, rulesClassification } from "./classify";
import { fteObservation } from "./collect";
import { decide } from "./resolve";

// The committed example profile: tests never depend on a private one.
const loaded = loadConfig(exampleProfile());
const cfg = loaded.radar;

describe("entity resolution (spec §9)", () => {
  const site = (uids: string[]) => ({ uids, liRegisters: [], title: null, pages: [], error: null });
  const firm = (name: string, uid: string, canton: string | null = "ZH") => ({ name, uid, legalSeat: null, canton, active: true });
  const input = { name: "Orion Bio", country: "CH", website: "orion.example", canton: "BS" };
  it("trusts the Impressum UID", () => {
    expect(decide(input, "orion.example", site(["CHE100200300"]), [])).toMatchObject({ uid: "CHE100200300", confidence: "high" });
  });
  it("accepts a single exact Zefix match in the same canton", () => {
    expect(decide(input, "orion.example", site([]), [firm("Orion Bio AG", "CHE100200300", "BS"), firm("Orion Biotechnology SA", "CHE100200400", "GE")])).toMatchObject({ uid: "CHE100200300", confidence: "high" });
  });
  it("takes the registered seat of a single exact match", () => {
    expect(decide(input, "orion.example", null, [firm("Orion Bio AG", "CHE1", "ZH")])).toMatchObject({ uid: "CHE1", canton: "ZH", confidence: "high" });
  });
  it("accepts one prefix match in the same canton", () => {
    expect(decide({ ...input, name: "Quanta", canton: "ZH" }, "quanta.so", null, [firm("Quanta Labs AG", "CHE3", "ZH")])).toMatchObject({ uid: "CHE3", confidence: "high" });
    expect(decide({ ...input, name: "Quanta", canton: "ZH" }, "quanta.so", null, [firm("Quanta Labs AG", "CHE3"), firm("Quanta Media GmbH", "CHE4")]).confidence).toBe("low");
  });
  it("is low confidence only when ambiguous or unidentifiable", () => {
    expect(decide(input, "orion.example", null, [firm("Orion Bio AG", "CHE1"), firm("Orion Bio GmbH", "CHE2")]).confidence).toBe("low");
    expect(decide(input, "orion.example", null, [])).toMatchObject({ uid: null, confidence: "high" }); // keyed by domain
    expect(decide(input, null, null, [])).toMatchObject({ uid: null, confidence: "low" });
  });
  it("keys non-Swiss companies by domain", () => {
    expect(decide({ ...input, country: "DE" }, "orion.example", null, [])).toMatchObject({ uid: null, domain: "orion.example", confidence: "high" });
  });
  it("reads the canton from Zefix", () => {
    expect(zefixCanton("Carouge (GE)", null)).toBe("GE");
    expect(zefixCanton("Basel", "https://bs.chregister.ch/cr-portal/auszug")).toBe("BS");
    expect(zefixCanton("Plan-les-Ouates", "http://app2.ge.ch/ecohrcinternet/extract")).toBe("GE");
  });
});

describe("sources", () => {
  it("maps a funding.tech.eu company to an observation in CHF", () => {
    const o = fteObservation(
      {
        id: "ID1",
        name: "Orion Bio",
        description: "AI foundation model for drug efficacy",
        website: "https://orion.example/",
        country: "Switzerland",
        city: "Basel",
        founded: null,
        sectors: ["Healthtech"],
        rounds: [{ id: "R1", url: "https://funding.tech.eu/deals/R1", date: "2026-10-27", stage: "Seed", amountEur: 11_210_762 }],
        investors: ["Creandum"],
        founders: [],
      },
      [],
      cfg,
    );
    expect(o).toMatchObject({ country: "CH", canton: "BS", domain: "orion.example", fteId: "ID1" });
    expect(o.rounds[0]).toMatchObject({ stage: "seed", currency: "EUR", amountChf: Math.round(11_210_762 * 0.94) });
  });
  it("drops funding.tech.eu rounds without a date unless the listing has one", () => {
    const page = { id: "ID2", name: "Undated", country: "Germany", city: "Berlin", founded: null, sectors: [], rounds: [{ id: "R1", url: "u1", date: null, stage: "Seed", amountEur: 1_000_000 }, { id: "R2", url: "u2", date: null, stage: "Seed", amountEur: 2_000_000 }] };
    const listed = [{ id: "R2", pageUrl: "u2", date: "2026-09-01", stage: "Seed", amountEur: 2_000_000, amountNative: 2_000_000, currency: "EUR", company: { id: "ID2", name: "Undated", country: "Germany", pageUrl: "p", city: "Berlin", founded: null, sectors: [] }, investors: [] }];
    const o = fteObservation(page, listed, cfg);
    expect(o.rounds.map((r) => r.date)).toEqual(["2026-09-01"]);
    expect(o.undatedRounds).toBe(1);
  });
  it("finds remote-first statements, not remote products", () => {
    // Homepage/about: only unambiguous team statements.
    expect(remoteSignalInText("We are a remote-first team across Europe")).toBe("remote-first");
    expect(remoteSignalInText("Wir arbeiten vollständig remote")).toBe("vollständig remote");
    expect(remoteSignalInText("The app for your distributed workforce")).toBeNull();
    expect(remoteSignalInText("Dokumente ortsunabhängig beglaubigen")).toBeNull();
    expect(remoteSignalInText("Collaboration software for remote teams")).toBeNull();
    // Careers and job-board pages: the broader phrases too, still never product terms.
    expect(remoteSignalInText("Senior Engineer · Remote (EU)", true)).toBe("Remote (EU");
    expect(remoteSignalInText("Wir arbeiten ortsunabhängig", true)).toBe("ortsunabhängig");
    expect(remoteSignalInText("Remote patient monitoring for clinics", true)).toBeNull();
    expect(remoteSignalInText("Our remote team ships remote monitoring", true)).toBe("remote team");
    expect(remoteSignalInText("Remote operation centre for mines", true)).toBeNull();
  });
  it("finds job boards behind careers pages", () => {
    const html = `<a href="https://acme.jobs.personio.de/">Jobs</a><script src="https://boards.greenhouse.io/embed/job_board/js?for=acmeco"></script><iframe src="https://jobs.ashbyhq.com/Acme"></iframe><a href="https://jobs.lever.co/acme-ai/123">x</a>`;
    expect(findBoards(html)).toEqual([
      { board: "personio", org: "acme" },
      { board: "ashby", org: "Acme" },
      { board: "greenhouse", org: "acmeco" },
      { board: "lever", org: "acme-ai" },
    ]);
  });
  it("spots companies in liquidation by their register name", async () => {
    const { IN_LIQUIDATION } = await import("./evaluate-all");
    expect(IN_LIQUIDATION.test("Muster Trading AG in Liquidation")).toBe(true);
    expect(IN_LIQUIDATION.test("Exemple SA en liquidation")).toBe(true);
    expect(IN_LIQUIDATION.test("Liquidity Labs AG")).toBe(false);
  });
  it("counts remote jobs only when open from Europe", () => {
    const j = (location: string, remote = true) => ({ title: "x", location, remote });
    expect(remoteFromEurope(j("Remote - Europe"))).toBe(true);
    expect(remoteFromEurope(j("Berlin / Remote"))).toBe(true);
    expect(remoteFromEurope(j("New York, NY"))).toBe(false);
    expect(remoteFromEurope(j("Remote (US)"))).toBe(false);
    expect(remoteFromEurope(j("Remote (US or EU)"))).toBe(true);
    expect(remoteFromEurope(j("Munich", false))).toBe(false);
  });
  it("accepts only real LinkedIn profile URLs", () => {
    expect(isLinkedinProfile("https://ch.linkedin.com/in/jane-doe")).toBe(true);
    expect(isLinkedinProfile("https://evil.tld/linkedin.com/in/jane")).toBe(false);
    expect(isLinkedinProfile("https://linkedin.com.evil.tld/in/jane")).toBe(false);
  });
  it("parses LinkedIn search results only when they name the company", () => {
    expect(parseLinkedinResult({ title: "Jane Doe - CFO - Acme AG | LinkedIn" }, "Acme")).toEqual({ name: "Jane Doe", headline: "CFO - Acme AG" });
    expect(parseLinkedinResult({ title: "Jane Doe - CFO - Other Corp | LinkedIn" }, "Acme")).toBeNull();
    // The company in the person's name or only in the snippet is no proof.
    expect(parseLinkedinResult({ title: "Ivy Doe - Fractional Chief Financial Officer | LinkedIn" }, "ivy")).toBeNull();
    expect(parseLinkedinResult({ title: "Jane Doe - CFO & Operations | LinkedIn", description: "Experience: Acme" }, "Acme")).toBeNull();
  });
  it("counts an X-ray headline only when it names this company, not a namesake", () => {
    // Namesakes: other firms that share a short company name.
    for (const h of ["Nova Co., Ltd. - Chief Financial Officer", "Chief Financial Officer, Nova Biopharma", "CFO, NOVA Bank"]) expect(headlineNamesCompany(h, "Nova")).toBe(false);
    for (const h of ["CFO - Orion Energy", "COO & CFO at Orion ...", "CFO, Orion Technology Group", "Controller/Director of Finance at ..."]) expect(headlineNamesCompany(h, "Orion")).toBe(false);
    expect(headlineNamesCompany("Vertex CFO", "Vertex")).toBe(false);
    expect(headlineNamesCompany("CFO at Lumosity", "Lumo")).toBe(false);
    expect(headlineNamesCompany("CFO at Acme…", "Acme")).toBe(false);
    // Real hits keep counting, with or without a DACH legal form, in any case.
    for (const h of ["CFO - Nova", "CFO at Nova | ex-UBS", "Chief Financial Officer @ NOVA", "Head of Finance, Nova AG", "CFO at nova since 2024", "Nova's CFO"]) expect(headlineNamesCompany(h, "Nova")).toBe(true);
    expect(headlineNamesCompany("VP Finance at Helix Genomics", "Helix Genomics SA")).toBe(true);
    expect(headlineNamesCompany("CFO - Zürich Robotics GmbH - Board member", "Zürich Robotics GmbH")).toBe(true);
    expect(headlineNamesCompany("Finance Director at Acme GmbH & Co. KG", "Acme")).toBe(true);
    expect(headlineNamesCompany("CFO at Acme.", "Acme")).toBe(true);
    expect(headlineNamesCompany("CFO", "")).toBe(false);
  });
  it("fills the reader into the prompt, and drops the paragraph without a bio", () => {
    const t = "open with {{role}}.\n{{about}}";
    expect(renderPrompt(t, { role: "a COO", about: "Jane: ex-COO." })).toBe("open with a COO.\n\nThe reader of the wedge is Jane: ex-COO. Do not mention the reader in the wedge; write the company-specific problem only.\n");
    expect(renderPrompt(t, { role: "a COO", about: "" })).toBe("open with a COO.\n");
  });
  it("falls back to source tags without Claude", () => {
    const c = rulesClassification({ name: "Coinx", description: null, website: null, country: "CH", city: null, sourceSectors: ["Crypto"], investors: [] });
    expect([c.sector, c.treasuryComplexity, c.source]).toEqual(["web3", true, "rules"]);
  });
});

describe("store + evaluate + sheet view (PGlite in memory)", () => {
  let mod: {
    ingest: typeof import("./ingest");
    evalAll: typeof import("./evaluate-all");
    store: typeof import("./store");
    sync: typeof import("../sheet/sync");
    client: typeof import("../../db/client");
  };

  beforeAll(async () => {
    process.env.PGLITE_DIR = "memory://";
    delete process.env.DATABASE_URL;
    mod = {
      ingest: await import("./ingest"),
      evalAll: await import("./evaluate-all"),
      store: await import("./store"),
      sync: await import("../sheet/sync"),
      client: await import("../../db/client"),
    };
    await mod.client.migrateDb();
  });
  afterAll(async () => mod.client.closeDb());

  it("merges a gazette increase and an announcement into one company and qualifies it after checks", async () => {
    const stats = mod.ingest.emptyIngestStats();
    // Same company from two sources: Kapitalradar (UID) and funding.tech.eu (domain, resolved UID given here).
    await mod.ingest.ingest(
      { source: "kapitalradar", name: "Acme Fintech AG", uid: "CHE111222333", country: "CH", canton: "ZH", description: "Payments software", kapitalradarTier: "likely_financing", rounds: [{ date: "2026-09-20", amount: null, currency: null, amountChf: null, stage: "unknown", sourceRef: "pub-1", confidence: "likely_financing", evidenceUrl: null }] },
      stats,
    );
    const fte = await mod.ingest.ingest(
      { source: "funding_tech_eu", name: "Acme Fintech", uid: "CHE111222333", domain: "acme.ch", fteId: "F1", country: "CH", sourceSectors: ["Fintech"], investors: ["Example Ventures"], rounds: [{ date: "2026-09-01", amount: 5_000_000, currency: "CHF", amountChf: 5_000_000, stage: "seed", sourceRef: "deal-1", confidence: "high", evidenceUrl: "https://funding.tech.eu/deals/deal-1" }] },
      stats,
    );
    expect(stats.new).toBe(1);
    expect(fte).toMatchObject({ domain: "acme.ch", fteId: "F1", sector: "fintech" });

    await mod.evalAll.evaluateAll(cfg, loaded.warm, "2026-11-01");
    let [c] = await mod.store.allCompanies();
    expect(c!.state).toBe("candidate"); // headcount and finance check pending
    expect(mod.ingest.wantsClaude(c!)).toBe(true); // rules sector, still in play
    expect(c!.scoreParts).toMatchObject({ warm_path: 3 });

    const d = await mod.client.db();
    const { companies } = await import("../../db/schema");
    await d.update(companies).set({ headcount: 14, enrichedAt: new Date(), financeCheck: "none_found", opsCheck: "none_found" });
    await mod.evalAll.evaluateAll(cfg, loaded.warm, "2026-11-01");
    [c] = await mod.store.allCompanies();
    expect(c!.state).toBe("qualified");

    const tabs = await mod.sync.tabContents("2026-11-01");
    const pipeline = tabs.get("Pipeline")!;
    expect(pipeline).toHaveLength(2);
    const header = pipeline[0] as string[];
    const row = pipeline[1]!;
    expect(row[header.indexOf("Company")]).toBe("Acme Fintech AG");
    expect(row[header.indexOf("Amount (CHF)")]).toBe("5.0M");
    expect(row[header.indexOf("State")]).toBe("qualified");
    // The digest keeps this week's signals with business dates in the last 45 days only.
    const digest = tabs.get("New this week")!.map((r) => r[2]);
    expect(digest).toContain("capital_increase"); // 20 Sep
    expect(digest).not.toContain("round_announced"); // 1 Sep, older than the window
  });

  it("keeps an open role only while the employer's own pages show it", async () => {
    const { employerControlled, markOpenRole, openListing, roleChecks } = await import("./roles");
    const { onEmployerHost } = await import("../sources/website");
    const { decodeEntities } = await import("../sources/jobboards");
    const { roleCheckOf } = await import("../domain/roles");
    const { signals } = await import("../../db/schema");
    const d = await mod.client.db();
    let [c] = await mod.store.allCompanies();
    expect(employerControlled("https://join.com/companies/a/1", c!.domain)).toBe(true);
    expect(employerControlled("https://careers.acme.ch/cfo", c!.domain)).toBe(true);
    expect(employerControlled("https://seedtable.com/jobs/1", c!.domain)).toBe(false);
    expect(employerControlled("https://www.ycombinator.com/companies/acme/jobs/1-cfo", c!.domain)).toBe(true);
    expect(employerControlled("https://www.ycombinator.com/jobs", c!.domain)).toBe(false);
    expect(employerControlled("https://evilycombinator.com/companies/x/jobs/1", c!.domain)).toBe(false);
    expect(employerControlled("http://join.com/companies/a/1", c!.domain)).toBe(false);

    const ctx = { cfg, asOf: "2026-11-10", log: () => {}, errors: [] as string[] };
    const check = async () => roleCheckOf((await d.select().from(signals).where(eq(signals.summary, "Open role: Head of Finance")))[0]!.detail)!;
    const onBoard = (titles: string[]) => ({
      site: async () => ({ boards: [{ name: "ashby:acme", owned: true, jobs: titles.map((title) => ({ title, location: "Zurich", url: "https://jobs.ashbyhq.com/acme/1" })) }], links: [] }),
      ad: async (url: string) => ({ url, gone: false, heading: "", text: "" }),
    });

    await markOpenRole(c!, "Head of Finance", "https://seedtable.com/jobs/1", "2026-11-10");
    [c] = await mod.store.allCompanies();
    expect(c!.jobs).toMatchObject({ finance: true, ops: false });
    expect((await mod.sync.tabContents("2026-11-10")).get("Focus")!.slice(1).flat()).toContain("1b · Role to confirm");

    expect(await roleChecks([c!], ctx, onBoard(["Head of Finance", "Designer"]))).toMatchObject({ checked: 1, live: 1 });
    expect(await check()).toMatchObject({ status: "live", location: "Zurich" });
    const focus = (await mod.sync.tabContents("2026-11-10")).get("Focus")!.slice(1).flat();
    expect(focus).toContain("1 · Open role");
    expect(focus).toContain("https://jobs.ashbyhq.com/acme/1");

    // Off the board: closed, the score signal goes, and the digest stops showing it.
    expect(await roleChecks([c!], ctx, onBoard(["Designer"]))).toMatchObject({ gone: 1 });
    [c] = await mod.store.allCompanies();
    expect(c!.jobs).toMatchObject({ finance: false, ops: false });
    const tabs = await mod.sync.tabContents("2026-11-10");
    expect(tabs.get("Focus")!.slice(1).flat()).not.toContain("1 · Open role");
    expect(tabs.get("New this week")!.flat().join(" ")).toContain("Role closed: Head of Finance");

    // A closed role is not re-checked, until research reports it again.
    expect(await roleChecks([c!], ctx, onBoard(["Head of Finance"]))).toMatchObject({ checked: 0 });
    await markOpenRole(c!, "Head of Finance", null, "2026-11-20");
    expect(await check()).toMatchObject({ status: "unconfirmed", seenAt: "2026-11-20" });

    // Nothing confirms it: unconfirmed for the allowed window, then closed.
    const quiet = { site: async () => ({ boards: [], links: [] }), ad: onBoard([]).ad };
    expect(await roleChecks([c!], { ...ctx, asOf: "2026-12-01" }, quiet)).toMatchObject({ unconfirmed: 1 });
    expect(await roleChecks([c!], { ...ctx, asOf: "2027-01-05" }, quiet)).toMatchObject({ gone: 1 });

    // An unreachable board says nothing: the status stays and the error is reported.
    await markOpenRole(c!, "Head of Finance", null, "2027-01-06");
    const errors: string[] = [];
    await roleChecks([c!], { ...ctx, errors }, { ...quiet, site: async () => { throw new Error("HTTP 503"); } });
    expect(errors[0]).toContain("HTTP 503");
    expect(await check()).toMatchObject({ status: "unconfirmed" });

    // A careers link counts only while it leads to the ad, not when it lands on a general jobs page.
    const listed = (heading: string | null) => ({
      site: async () => ({ boards: [], links: [{ title: "Head of Finance (m/f/d)", location: "", url: "https://acme.ch/jobs/hof" }] }),
      ad: async (url: string) => (heading === null ? null : { url, gone: false, heading, text: `${heading} Head of Finance (m/f/d)` }),
    });
    expect(await roleChecks([c!], ctx, listed("Head of Finance at Acme"))).toMatchObject({ live: 1 });
    expect(await roleChecks([c!], ctx, listed(null))).toMatchObject({ live: 1 });
    expect(await roleChecks([c!], ctx, listed("Jobs at Acme"))).toMatchObject({ unconfirmed: 1 });

    // Only links naming the role are opened, each once and at most three.
    const reads: string[] = [];
    const generalPage = async (url: string) => (reads.push(url), { url, gone: false, heading: "Jobs at Acme", text: "" });
    const link = (title: string, n: number) => ({ title, location: "", url: `https://acme.ch/${n}` });
    const links = [link("Benefits", 0), link("Head of Finance", 1), link("Head of Finance (m/f/d)", 1), link("CFO", 2), link("Head of Finance Berlin", 3), link("Head of Finance Zurich", 4)];
    expect(await openListing("Head of Finance", links, generalPage)).toBeNull();
    expect(reads).toEqual(["https://acme.ch/1", "https://acme.ch/2", "https://acme.ch/3"]);

    // A link must be https on the company's own host or a hosted job board.
    expect(onEmployerHost("https://jobs.acme.ch/cfo", ["acme.ch"])).toBe(true);
    expect(onEmployerHost("https://notacme.ch/cfo", ["acme.ch"])).toBe(false);
    expect(onEmployerHost("http://acme.ch/cfo", ["acme.ch"])).toBe(false);
    expect(onEmployerHost("https://169.254.169.254/latest", ["acme.ch", null])).toBe(false);
    expect(decodeEntities("Kaufm&auml;nnische Leitung &amp; Finance&#160;&#x41; &#99999999; &foo;")).toBe("Kaufmännische Leitung & Finance A &#99999999; &foo;");

    // Most roles closing at once is held and reported, not applied.
    const held = { ...ctx, errors: [] as string[], cfg: { ...cfg, checks: { ...cfg.checks, roleClosureAlarmMin: 1 } } };
    expect(await roleChecks([c!], held, onBoard(["Designer"]))).toMatchObject({ closures_held: 1, gone: 0 });
    expect(held.errors[0]).toContain("held for review");
    expect(await check()).toMatchObject({ status: "unconfirmed" });
  });

  it("keeps an edit made in one tab when the company sits in two", async () => {
    const [c] = await mod.store.allCompanies();
    const tabs = new Map<string, string[][]>();
    const fake = {
      tabs: async () => [...tabs.keys()].map((title, sheetId) => ({ title, sheetId })),
      batchUpdate: async (requests: { addSheet?: { properties: { title: string } } }[]) => {
        for (const r of requests) if (r.addSheet) tabs.set(r.addSheet.properties.title, []);
      },
      read: async (tab: string) => tabs.get(tab) ?? [],
      replace: async (tab: string, rows: readonly (readonly (string | number)[])[]) => void tabs.set(tab, rows.map((r) => r.map(String))),
    };
    const sheet = fake as unknown as import("../sheet/google").SheetClient;
    const cell = (tab: string, column: string) => {
      const [header = [], ...rows] = tabs.get(tab)!;
      const row = rows.find((r) => r[header.indexOf("company_id")] === c!.id)!;
      return { row, index: header.indexOf(column) };
    };
    const get = (tab: string, column: string) => {
      const { row, index } = cell(tab, column);
      return row[index];
    };
    const set = (tab: string, column: string, value: string) => {
      const { row, index } = cell(tab, column);
      row[index] = value;
    };

    await mod.sync.writeSheet(sheet, "2026-11-10");
    expect(get("Focus", "Outreach status")).toBe("");

    set("Pipeline", "Outreach status", "contacted");
    set("Pipeline", "Notes", "Applied through the ad.");
    expect(await mod.sync.takeHumanEdits(sheet, "2026-11-10")).toMatchObject({ statusChanges: 1 });
    // No tab may keep the old value: the next run would read it as a new edit and undo this one.
    expect(get("Focus", "Outreach status")).toBe("contacted");
    expect(get("Focus", "Notes")).toBe("Applied through the ad.");

    expect(await mod.sync.takeHumanEdits(sheet, "2026-11-11")).toMatchObject({ statusChanges: 0 });
    expect(get("Pipeline", "Outreach status")).toBe("contacted");
    expect(get("Pipeline", "Notes")).toBe("Applied through the ad.");
  });
});
