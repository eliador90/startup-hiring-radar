import { describe, expect, it } from "vitest";
import { careersLinkOpen, decideRole, matchesRole, openRoleTitle, pickOpenRole } from "./roles";
import { jobSignals } from "./titles";

const board = (titles: string[], owned = true, name = "ashby:acme") => ({ name, owned, jobs: titles.map((title) => ({ title, location: "Berlin", url: `https://jobs.ashbyhq.com/acme/${title.length}` })) });
const none = { boards: [], listing: null, ad: null };

describe("open roles", () => {
  it("matches the same role in other words, never a junior one", () => {
    expect(matchesRole("COO", "Chief of Operations")).toBe(true);
    expect(matchesRole("Head of Finance", "Head of Finance (f/m/d)")).toBe(true);
    expect(matchesRole("Head of Finance", "CFO")).toBe(true);
    expect(matchesRole("Fractional Finance Manager", "Fractional Finance Manager")).toBe(true);
    expect(matchesRole("Finance Lead", "Finance Manager - AI Native (m/f/d)")).toBe(false);
    expect(matchesRole("Head of Finance", "Finance Working Student (f/m/d)")).toBe(false);
    expect(matchesRole("Head of Finance", "Head of UK Lab Operations")).toBe(false);
    expect(matchesRole("COO", "Account Coordinator")).toBe(false);
  });
  it("sorts a title into finance, ops, both or neither", () => {
    expect(jobSignals(["Head of Finance"])).toMatchObject({ finance: true, ops: false });
    expect(jobSignals(["COO"])).toMatchObject({ finance: false, ops: true });
    expect(jobSignals(["Head of Finance & Operations"])).toMatchObject({ finance: true, ops: true });
    expect(jobSignals(["Leiter Finanzen"])).toMatchObject({ finance: true, ops: false });
    expect(jobSignals(["Founding Engineer"])).toMatchObject({ finance: false, ops: false });
  });
  it("is live when a job board lists it, and keeps the ad link", () => {
    expect(decideRole("Head of Finance", { ...none, boards: [board(["Lab Tech", "Head of Finance"], false)] })).toMatchObject({ status: "live", url: "https://jobs.ashbyhq.com/acme/15", location: "Berlin" });
  });
  it("is live when a careers page links it", () => {
    const listing = { title: "Head of Finance (m/w/d) Offenburg", location: "", url: "https://acme.io/karriere/hof" };
    expect(decideRole("Head of Finance", { ...none, listing })).toMatchObject({ status: "live", url: "https://acme.io/karriere/hof", title: "Head of Finance" });
  });
  it("counts a careers link only while its page still shows the role", () => {
    const page = (heading: string, text = "") => ({ url: "https://acme.io/karriere/hof", gone: false, heading, text });
    expect(careersLinkOpen("Head of Finance", page("Head of Finance (m/w/d) gesucht!"))).toBe(true);
    expect(careersLinkOpen("Head of Finance", page("Jobs & Karriere bei Acme", "Head of Finance (m/w/d) Vollzeit in Offenburg"))).toBe(false);
    expect(careersLinkOpen("Head of Finance", page("Head of Finance", "This job is no longer available."))).toBe(false);
    expect(careersLinkOpen("Head of Finance", { ...page(""), gone: true })).toBe(false);
    expect(careersLinkOpen("Head of Finance", null)).toBe(true);
  });
  it("is gone when the company's own board no longer lists it", () => {
    expect(decideRole("Finance Lead", { ...none, boards: [board(["Finance Manager - AI Native"])] })).toMatchObject({ status: "gone" });
  });
  it("does not trust a guessed board to say a role is gone", () => {
    expect(decideRole("Finance Lead", { ...none, boards: [board(["Designer"], false)] }).status).toBe("unconfirmed");
  });
  const ad = { url: "https://join.com/companies/a/1", gone: false, heading: "Nova: Chief of Operations", text: "Chief of Operations. Apply now." };
  it("reads a closed ad as gone, even if it still names the role or a guessed board lists one", () => {
    const closed = { ...ad, text: "Chief of Operations. This job is no longer available." };
    expect(decideRole("COO", { ...none, ad: closed }).status).toBe("gone");
    expect(decideRole("COO", { ...none, ad: { ...ad, gone: true } }).status).toBe("gone");
    expect(decideRole("COO", { ...none, ad: closed, boards: [board(["COO"], false, "lever:nova")] }).status).toBe("gone");
  });
  it("takes an ad as live only when its heading names the role", () => {
    expect(decideRole("COO", { ...none, ad })).toMatchObject({ status: "live", url: ad.url });
    expect(decideRole("COO", { ...none, ad, boards: [board(["COO"], false)] })).toMatchObject({ status: "live", url: ad.url, location: "Berlin" });
    expect(decideRole("Head of Finance", { ...none, ad: { ...ad, heading: "Our team", text: "Jane, our Head of Finance" } }).status).toBe("unconfirmed");
    expect(decideRole("Head of Finance", { ...none, ad: { ...ad, heading: "Accountant", text: "Reports to the Head of Finance" } }).status).toBe("unconfirmed");
  });
  it("stays unconfirmed with nothing to go on", () => {
    expect(decideRole("Head of Finance", none)).toMatchObject({ status: "unconfirmed", url: null });
  });
  it("shows a confirmed finance or ops role first, a closed one never", () => {
    const post = (summary: string, date: string, status: string | null, evidenceUrl: string | null = null) => ({ summary, date, evidenceUrl, detail: status ? { roleCheck: { status, title: null } } : {} });
    expect(pickOpenRole([post("Open role: COO", "2026-11-02", "gone")])).toBeNull();
    expect(pickOpenRole([post("Job posted: Founding Engineer", "2026-11-02", "live")])).toBeNull();
    expect(pickOpenRole([post("Open role: COO (from research notes)", "2026-11-02", null)])).toEqual({ title: "COO", location: null, url: null, confirmed: false });
    expect(pickOpenRole([post("Open role: COO", "2026-11-03", "unconfirmed"), post("Open role: CFO", "2026-10-01", "live", "https://x.io/1")])).toEqual({ title: "CFO", location: null, url: "https://x.io/1", confirmed: true });
    expect(openRoleTitle("Job posted: CFO")).toBe("CFO");
  });
});
