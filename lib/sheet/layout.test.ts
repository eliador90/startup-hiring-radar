import { describe, expect, it } from "vitest";
import { closeLabel, COMPANY_COLUMNS, focusRows, focusTier, parseFix, parseStatus, readHumanRows, readInbox, tabFor, type CompanyView } from "./layout";

describe("sheet layout", () => {
  it("reads human columns by header name, whatever the column order", () => {
    const header = ["Notes", "company_id", "Outreach status", "Do not contact", "Priority", "Wedge (one line)", "Fix", "Company"];
    const rows = readHumanRows([header, ["met at Fintech day", "c1", "In conversation", "", "A", "Edited wedge", "sector=fintech", "Acme"], ["", "", "contacted"], ["", "c2", "emailed", "x", "", "", "", "Beta"]]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ companyId: "c1", human: { status: "in_conversation", priority: "A", notes: "met at Fintech day", doNotContact: false }, fix: "sector=fintech", wedge: "Edited wedge", badStatus: null });
    expect(rows[1]).toMatchObject({ companyId: "c2", human: { status: "", doNotContact: true }, badStatus: "emailed" });
  });
  it("parses statuses and fixes", () => {
    expect(parseStatus("Contacted")).toBe("contacted");
    expect(parseStatus("not interested")).toBe("not_interested");
    expect(parseStatus("maybe")).toBeNull();
    expect(parseFix("domain=acme.ch; sector = fintech\nexclude; banana")).toEqual({
      fixes: [
        { kind: "domain", value: "acme.ch" },
        { kind: "sector", value: "fintech" },
        { kind: "exclude", value: "" },
      ],
      errors: ["banana"],
    });
  });
  it("sorts the Focus funnel: open roles, in progress, A, B, new to triage", () => {
    const view = (over: Partial<CompanyView>): CompanyView => ({
      id: "x", name: "X", domain: "x.ch", country: "CH", canton: "ZH", city: "Zurich", sector: "fintech", stage: "seed", lastRoundDate: "2026-09-01", amountChf: 3e6,
      amountSource: null, totalRaisedChf: 3e6, headcount: null, employeesRange: "11-50", founded: 2024, runwayMonthsLeft: null, engagementFit: [], compHint: null,
      roleAngles: [], financeCheck: null, opsCheck: null, score: 3, state: "candidate", closeReason: null, flags: [], wedge: "w", founderName: null,
      founderLinkedin: null, evidence: [], firstSeen: "2026-10-01", lastChange: null, human: { status: "", priority: "", notes: "", doNotContact: false }, fix: "", ...over,
    });
    const it = (over: Partial<CompanyView>, role: string | null = null, confirmed = true) => ({ view: view(over), manual: false, openRole: role ? { title: role, location: confirmed ? "Munich" : null, url: "https://jobs.ashbyhq.com/x/1", confirmed } : null });
    const asOf = "2026-11-03";
    expect(focusTier(it({}, "Head of Finance"), asOf)).toBe("1 · Open role");
    expect(focusTier(it({}, "Head of Finance", false), asOf)).toBe("1b · Role to confirm");
    expect(focusTier(it({ human: { status: "contacted", priority: "A", notes: "", doNotContact: false } }, "Head of Finance"), asOf)).toBe("2 · In progress");
    expect(focusTier(it({ human: { status: "", priority: "a", notes: "", doNotContact: false } }), asOf)).toBe("3 · Reach out: A");
    expect(focusTier(it({ human: { status: "", priority: "B", notes: "", doNotContact: false } }), asOf)).toBe("4 · Reach out: B");
    expect(focusTier(it({ firstSeen: "2026-10-30" }), asOf)).toBe("5 · Triage");
    expect(focusTier(it({}), asOf)).toBeNull(); // old, no priority
    expect(focusTier(it({ human: { status: "", priority: "C", notes: "", doNotContact: false } }), asOf)).toBeNull();
    expect(focusTier(it({ state: "closed" }, "Head of Finance"), asOf)).toBeNull();
    const rows = focusRows([it({ id: "b", human: { status: "", priority: "B", notes: "", doNotContact: false } }), it({ id: "u" }, "COO", false), it({ id: "r" }, "Finance Lead")], asOf);
    expect(rows.slice(1).map((r) => r[0])).toEqual(["1 · Open role", "1b · Role to confirm", "4 · Reach out: B"]);
    expect(rows[1]).toContain("https://jobs.ashbyhq.com/x/1");
    expect(rows[1]!.join(" ")).toContain("hiring: Finance Lead (Munich)");
    expect(rows[2]!.join(" ")).toContain("role unconfirmed: COO");
  });
  it("reads only the human columns a tab has", () => {
    const [r] = readHumanRows([["Company", "Priority", "Outreach status", "company_id"], ["X", "A", "contacted", "c1"]]);
    expect(r).toMatchObject({ human: { priority: "A", status: "contacted" }, fix: null });
    expect("doNotContact" in r!.human).toBe(false);
  });
  it("says why a company is closed", () => {
    expect(closeLabel({ closeReason: "out_of_scope", flags: ["runway_unknown", "not_remote_first"], sector: "saas" })).toBe("no remote-first signal");
    expect(closeLabel({ closeReason: "out_of_scope", flags: ["sector_not_in_scope"], sector: "other" })).toBe("sector out of scope (other)");
    expect(closeLabel({ closeReason: "out_of_scope", flags: ["excluded_by_fix", "stage_too_late"], sector: "ai" })).toBe("excluded by you");
    expect(closeLabel({ closeReason: "finance_leader_hired", flags: [], sector: "ai" })).toBe("finance_leader_hired");
  });
  it("routes companies to tabs", () => {
    expect(tabFor({ state: "qualified", flags: [] }, false)).toBe("Pipeline");
    expect(tabFor({ state: "candidate", flags: ["low_confidence_match"] }, false)).toBe("Review");
    expect(tabFor({ state: "watch", flags: [] }, false)).toBe("Watch");
    expect(tabFor({ state: "watch", flags: [] }, true)).toBe("Pipeline");
    expect(tabFor({ state: "closed", flags: ["low_confidence_match"] }, true)).toBe("Closed");
  });
  it("keeps company_id last and the human columns together", () => {
    expect(COMPANY_COLUMNS.at(-1)).toBe("company_id");
    expect(readInbox([["Name or domain", "Note"], ["acme.ch", "intro via TX"], ["", "x"]])).toEqual([{ input: "acme.ch", note: "intro via TX" }]);
  });
});
