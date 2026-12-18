// Spec §10: tabs, columns, ownership. Pure: rows in, cell values out, and back. Columns are found
// by header name on read-back, so you can reorder or add columns in the Sheet freely.
import { formatChfM } from "../domain/basics";
import type { OpenRole } from "../domain/roles";
import { OUTREACH_STATUSES, type OutreachStatus } from "../domain/vocab";

export const TABS = ["Focus", "Pipeline", "New this week", "Watch", "Inbox", "Review", "Closed"] as const;
export type Tab = (typeof TABS)[number];
export const COMPANY_TABS = ["Pipeline", "Watch", "Review", "Closed"] as const satisfies readonly Tab[];
/** Tabs whose human columns are read back (Focus carries a subset of them). */
export const EDITABLE_TABS = ["Focus", ...COMPANY_TABS] as const satisfies readonly Tab[];

// ---- Focus: the outreach funnel ------------------------------------------------------------

export const FOCUS_COLUMNS = [
  "Tier",
  "Company",
  "Next step",
  "Why now",
  "Ad link",
  "Where",
  "Sector",
  "Employees",
  "Founder",
  "Founder LinkedIn",
  "Website",
  "Opener (wedge)",
  "Priority",
  "Outreach status",
  "Notes",
  "company_id",
] as const;

export const FOCUS_TIERS = ["1 · Open role", "1b · Role to confirm", "2 · In progress", "3 · Reach out: A", "4 · Reach out: B", "5 · Triage"] as const;

export interface FocusItem {
  view: CompanyView;
  manual: boolean;
  /** An advertised finance/ops leadership role not known to be closed, if any. */
  openRole: OpenRole | null;
}

const IN_PROGRESS_STEP: Record<string, string> = {
  contacted: "Follow up if no reply after 7 days",
  replied: "Reply and book a call",
  call: "Send a short proposal (fractional first) after the call",
  in_conversation: "Keep momentum: next step agreed?",
};

/** Funnel tier, or null when a company is not for the Focus list right now. */
export function focusTier(i: FocusItem, asOf: string): (typeof FOCUS_TIERS)[number] | null {
  const v = i.view;
  const status = v.human.status;
  if (v.human.doNotContact || status === "not_interested" || v.state === "closed") return null;
  if (status) return "2 · In progress";
  if (i.openRole) return i.openRole.confirmed ? "1 · Open role" : "1b · Role to confirm";
  if (v.state === "watch" && !i.manual) return null;
  const priority = v.human.priority.toUpperCase();
  if (priority === "A") return "3 · Reach out: A";
  if (priority === "B") return "4 · Reach out: B";
  if (!priority && v.firstSeen >= addDaysIso(asOf, -14)) return "5 · Triage";
  return null;
}

const addDaysIso = (iso: string, days: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

export function focusRows(items: readonly FocusItem[], asOf: string): Cell[][] {
  const rows = items
    .map((i) => ({ i, tier: focusTier(i, asOf) }))
    .filter((x): x is { i: FocusItem; tier: (typeof FOCUS_TIERS)[number] } => x.tier !== null)
    .sort((a, b) => FOCUS_TIERS.indexOf(a.tier) - FOCUS_TIERS.indexOf(b.tier) || b.i.view.score - a.i.view.score || a.i.view.name.localeCompare(b.i.view.name))
    .map(({ i, tier }) => {
      const v = i.view;
      const round = v.lastRoundDate ? `raised ${v.amountChf ? `CHF ${formatChfM(v.amountChf)} ` : ""}${(v.stage ?? "").replace("_", " ")} ${v.lastRoundDate.slice(0, 7)}`.replace(/\s+/g, " ") : "";
      const next: Record<typeof tier, string> = {
        "1 · Open role": `Apply through the ad, then message the founder about the ${i.openRole?.title}`,
        "1b · Role to confirm": `Find the ad for the ${i.openRole?.title} first: no employer page confirms it yet`,
        "2 · In progress": IN_PROGRESS_STEP[v.human.status] ?? "Follow up",
        "3 · Reach out: A": "Send a short intro using the opener",
        "4 · Reach out: B": "Send an intro once the A batch is out",
        "5 · Triage": "Set Priority A/B/C, or exclude in the Pipeline tab's Fix",
      };
      const values: Record<(typeof FOCUS_COLUMNS)[number], Cell> = {
        Tier: tier,
        Company: v.name,
        "Next step": next[tier],
        "Why now": [i.openRole ? `${i.openRole.confirmed ? "hiring" : "role unconfirmed"}: ${i.openRole.title}${i.openRole.location ? ` (${i.openRole.location})` : ""}` : "", round].filter(Boolean).join("; "),
        "Ad link": i.openRole?.url ?? "",
        Where: [v.city ?? v.canton, v.country].filter(Boolean).join(", "),
        Sector: v.sector ?? "",
        Employees: v.headcount ?? v.employeesRange ?? "",
        Founder: v.founderName ?? "",
        "Founder LinkedIn": v.founderLinkedin ?? "",
        Website: v.domain ? `https://${v.domain}` : "",
        "Opener (wedge)": v.wedge ?? "",
        Priority: v.human.priority,
        "Outreach status": v.human.status,
        Notes: v.human.notes,
        company_id: v.id,
      };
      return FOCUS_COLUMNS.map((c) => values[c]);
    });
  return [[...FOCUS_COLUMNS], ...rows];
}

export const HUMAN_COLUMNS = ["Outreach status", "Priority", "Notes", "Do not contact", "Fix"] as const;
export const COMPANY_COLUMNS = [
  "Company",
  "Domain",
  "Region",
  "Canton",
  "City",
  "Sector",
  "Stage",
  "Last round date",
  "Amount (CHF)",
  "Amount source",
  "Total raised",
  "Headcount",
  "Employees (CB)",
  "Founded",
  "Runway est. (months left)",
  "Engagement fit",
  "Comp hint",
  "Role angles",
  "Finance check",
  "Ops check",
  "Score",
  "State",
  "Flags",
  "Wedge (one line)",
  "Founder name",
  "Founder LinkedIn URL",
  "Evidence links",
  "First seen",
  "Last change",
  ...HUMAN_COLUMNS,
  "company_id",
] as const;
export type CompanyColumn = (typeof COMPANY_COLUMNS)[number];

export const INBOX_COLUMNS = ["Name or domain", "Note", "Status"] as const;
export const DIGEST_COLUMNS = ["Date", "Company", "Change", "Detail", "Evidence", "State", "company_id"] as const;

export type Cell = string | number;

export interface CompanyView {
  id: string;
  name: string;
  domain: string | null;
  country: string | null;
  canton: string | null;
  city: string | null;
  sector: string | null;
  stage: string | null;
  lastRoundDate: string | null;
  amountChf: number | null;
  amountSource: string | null;
  totalRaisedChf: number | null;
  headcount: number | null;
  /** Employee range from Crunchbase, e.g. "11-50". */
  employeesRange: string | null;
  founded: number | null;
  runwayMonthsLeft: number | null;
  engagementFit: string[];
  compHint: string | null;
  roleAngles: string[];
  financeCheck: string | null;
  opsCheck: string | null;
  score: number;
  state: string;
  closeReason: string | null;
  flags: string[];
  wedge: string | null;
  founderName: string | null;
  founderLinkedin: string | null;
  evidence: string[];
  firstSeen: string;
  lastChange: string | null;
  human: HumanValues;
  fix: string;
}

export interface HumanValues {
  status: OutreachStatus;
  priority: string;
  notes: string;
  doNotContact: boolean;
}

export function companyRow(v: CompanyView): Cell[] {
  const values: Record<CompanyColumn, Cell> = {
    Company: v.name,
    Domain: v.domain ?? "",
    Region: v.country ?? "",
    Canton: v.canton ?? "",
    City: v.city ?? "",
    Sector: v.sector ?? "",
    Stage: v.stage ?? "",
    "Last round date": v.lastRoundDate ?? "",
    "Amount (CHF)": v.amountChf === null ? "" : formatChfM(v.amountChf),
    "Amount source": v.amountSource ?? "",
    "Total raised": v.totalRaisedChf === null ? "" : formatChfM(v.totalRaisedChf),
    Headcount: v.headcount ?? "",
    "Employees (CB)": v.employeesRange ?? "",
    Founded: v.founded ?? "",
    "Runway est. (months left)": v.runwayMonthsLeft ?? "",
    "Engagement fit": v.engagementFit.join(", "),
    "Comp hint": v.compHint ?? "",
    "Role angles": v.roleAngles.join(", "),
    "Finance check": v.financeCheck ?? "not checked",
    "Ops check": v.opsCheck ?? "not checked",
    Score: v.score,
    State: v.closeReason ? `${v.state}: ${closeLabel(v)}` : v.state,
    Flags: v.flags.join(", "),
    "Wedge (one line)": v.wedge ?? "",
    "Founder name": v.founderName ?? "",
    "Founder LinkedIn URL": v.founderLinkedin ?? "",
    "Evidence links": v.evidence.slice(0, 4).join(" "),
    "First seen": v.firstSeen,
    "Last change": v.lastChange ?? "",
    "Outreach status": v.human.status,
    Priority: v.human.priority,
    Notes: v.human.notes,
    "Do not contact": v.human.doNotContact ? "TRUE" : "",
    Fix: v.fix,
    company_id: v.id,
  };
  return COMPANY_COLUMNS.map((c) => values[c]);
}

/** Why a company is closed, in words: the most specific flag first, else the close reason. */
const CLOSE_LABELS: [flag: string, label: (v: Pick<CompanyView, "sector">) => string][] = [
  ["excluded_by_fix", () => "excluded by you"],
  ["acquired", () => "acquired"],
  ["company_closed", () => "company closed"],
  ["not_remote_first", () => "no remote-first signal"],
  ["country_not_covered", () => "country not covered"],
  ["excluded_sector", (v) => `excluded sector (${v.sector})`],
  ["sector_not_in_scope", (v) => `sector out of scope (${v.sector})`],
  ["sector_needs_remote_or_local", (v) => `${v.sector}: needs a remote signal or local-area HQ`],
  ["stage_too_late", () => "too late stage (Series C+)"],
  ["series_b_over_cap", () => "Series B over CHF 30M raised"],
  ["team_too_large", () => "more than 60 people"],
  ["round_below_minimum", () => "last round below CHF 1M"],
  ["no_equity_round", () => "no equity round (debt or grants only)"],
  ["round_older_than_24_months", () => "last round over 24 months ago"],
  ["runway_low", () => "runway estimate under 12 months"],
];

export function closeLabel(v: Pick<CompanyView, "closeReason" | "flags" | "sector">): string {
  if (v.closeReason !== "out_of_scope" && v.closeReason !== "runway_low") return v.closeReason ?? "";
  return CLOSE_LABELS.find(([flag]) => v.flags.includes(flag))?.[1](v) ?? v.closeReason;
}

/** Which company tab a company belongs on. Low-confidence matches go to Review (spec §9). */
export function tabFor(v: Pick<CompanyView, "state" | "flags">, manual: boolean): (typeof COMPANY_TABS)[number] {
  if (v.state === "closed") return "Closed";
  if (v.flags.includes("low_confidence_match")) return "Review";
  if (manual || v.state === "qualified" || v.state === "candidate" || v.state === "contacted" || v.state === "in_conversation") return "Pipeline";
  return "Watch";
}

const STATE_ORDER: Record<string, number> = { in_conversation: 0, contacted: 1, qualified: 2, candidate: 3, watch: 4, closed: 5 };
export const sortForTab = (a: CompanyView, b: CompanyView) => (STATE_ORDER[a.state] ?? 9) - (STATE_ORDER[b.state] ?? 9) || b.score - a.score || a.name.localeCompare(b.name);

// ---- read-back ------------------------------------------------------------------------------

const truthy = (s: string) => /^(true|yes|ja|x|1|✓|y)$/i.test(s.trim());

export function parseStatus(raw: string): OutreachStatus | null {
  const s = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (s === "in_convo" || s === "conversation") return "in_conversation";
  return (OUTREACH_STATUSES as readonly string[]).includes(s) ? (s as OutreachStatus) : null;
}

export interface HumanRow {
  companyId: string;
  /** Only the human columns this tab has (Focus carries no "Do not contact"). */
  human: Partial<HumanValues>;
  /** null when the tab has no Fix column. */
  fix: string | null;
  wedge: string;
  /** Raw status that did not parse (reported, not applied). */
  badStatus: string | null;
}

/** Parse an editable tab (header row first) into the human-owned values per company_id. */
export function readHumanRows(values: readonly (readonly string[])[]): HumanRow[] {
  const [header, ...rows] = values;
  if (!header) return [];
  const col = (name: string) => header.findIndex((h) => h.trim() === name);
  const id = col("company_id");
  if (id < 0) return [];
  const has = (name: string) => col(name) >= 0;
  const at = (r: readonly string[], name: string) => {
    const i = col(name);
    return i < 0 ? "" : String(r[i] ?? "");
  };
  return rows
    .filter((r) => (r[id] ?? "").trim())
    .map((r) => {
      const rawStatus = at(r, "Outreach status");
      const status = parseStatus(rawStatus);
      const human: Partial<HumanValues> = {};
      if (has("Outreach status")) human.status = status ?? "";
      if (has("Priority")) human.priority = at(r, "Priority").trim();
      if (has("Notes")) human.notes = at(r, "Notes");
      if (has("Do not contact")) human.doNotContact = truthy(at(r, "Do not contact"));
      return {
        companyId: r[id]!.trim(),
        human,
        fix: has("Fix") ? at(r, "Fix").trim() : null,
        wedge: at(r, "Wedge (one line)").trim(),
        badStatus: rawStatus.trim() && !status ? rawStatus : null,
      };
    });
}

export type FixKind = "domain" | "uid" | "sector" | "country" | "exclude" | "accept" | "merge";
export interface Fix {
  kind: FixKind;
  value: string;
}

/** "domain=acme.ch; sector=fintech; exclude" → fixes. Unknown parts are returned as errors. */
export function parseFix(raw: string): { fixes: Fix[]; errors: string[] } {
  const fixes: Fix[] = [];
  const errors: string[] = [];
  for (const part of raw.split(/[;\n]+/).map((p) => p.trim()).filter(Boolean)) {
    const m = /^(domain|uid|sector|country|merge)\s*[=:]\s*(.+)$/i.exec(part);
    if (m) fixes.push({ kind: m[1]!.toLowerCase() as FixKind, value: m[2]!.trim() });
    else if (/^(exclude|accept)$/i.test(part)) fixes.push({ kind: part.toLowerCase() as FixKind, value: "" });
    else errors.push(part);
  }
  return { fixes, errors };
}

export const formatFixes = (fixes: readonly Fix[]) => fixes.map((f) => (f.value ? `${f.kind}=${f.value}` : f.kind)).join("; ");

export function readInbox(values: readonly (readonly string[])[]): { input: string; note: string }[] {
  const [header, ...rows] = values;
  if (!header) return [];
  const i = header.findIndex((h) => h.trim() === "Name or domain");
  const n = header.findIndex((h) => h.trim() === "Note");
  return rows.map((r) => ({ input: String(r[i] ?? "").trim(), note: n < 0 ? "" : String(r[n] ?? "").trim() })).filter((r) => r.input);
}
