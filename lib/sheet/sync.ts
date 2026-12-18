// Spec §10 sync: read the human columns back first, then rewrite the machine view. The sync key is
// the hidden company_id column. Without Sheet credentials the same tabs are written as CSV files
// to .data/export/ (the step-3 review list), and there is nothing to read back.
import { mkdirSync, writeFileSync } from "node:fs";
import { and, eq, gte, isNull } from "drizzle-orm";
import { db } from "../../db/client";
import { companies, contacts, inbox, outreach, overrides, rounds, signals } from "../../db/schema";
import { addDays, canonicalUid, monthKey, normalizeDomain } from "../domain/basics";
import { equityRounds, parseEmployeeRange } from "../domain/evaluate";
import { openRoleTitle, pickOpenRole, roleCheckOf } from "../domain/roles";
import { isFounderTitle } from "../domain/titles";
import { OUTREACH_STATUSES, SECTORS } from "../domain/vocab";
import { purgeCompany } from "../pipeline/cache";
import { addSignal, allCompanies, mergeCompanies, toRoundFact, type CompanyRow } from "../pipeline/store";
import { queueInbox } from "../pipeline/inbox";
import type { SheetClient } from "./google";
import {
  COMPANY_COLUMNS,
  COMPANY_TABS,
  DIGEST_COLUMNS,
  EDITABLE_TABS,
  FOCUS_COLUMNS,
  focusRows,
  formatFixes,
  INBOX_COLUMNS,
  parseFix,
  readHumanRows,
  readInbox,
  sortForTab,
  tabFor,
  TABS,
  companyRow,
  type Cell,
  type CompanyView,
  type Fix,
  type HumanRow,
  type HumanValues,
  type Tab,
} from "./layout";

// ---- read-back ------------------------------------------------------------------------------

export interface ReadBackResult {
  statusChanges: number;
  fixesApplied: number;
  inboxQueued: number;
  warnings: string[];
}

async function readBack(sheet: SheetClient, asOf: string): Promise<ReadBackResult> {
  const out: ReadBackResult = { statusChanges: 0, fixesApplied: 0, inboxQueued: 0, warnings: [] };
  const existing = new Set((await sheet.tabs()).map((t) => t.title));
  const rows: HumanRow[] = [];
  for (const tab of EDITABLE_TABS) if (existing.has(tab)) rows.push(...readHumanRows(await sheet.read(tab)));
  const d = await db();
  // Loaded once; most rows are unchanged since the last run and cost no write.
  const [all, outreachRows, overrideRows] = await Promise.all([allCompanies(), d.select().from(outreach), d.select().from(overrides)]);
  const byId = new Map(all.map((c) => [c.id, c]));
  const prevOutreach = new Map(outreachRows.map((o) => [o.companyId, o]));
  const overridesBy = Map.groupBy(overrideRows, (o) => o.companyId);
  // A company can appear in two tabs (Focus and Pipeline). Field by field, a value counts only
  // where it differs from what is stored, so an unedited copy never undoes an edit in the other tab.
  for (const [companyId, copies] of Map.groupBy(rows, (r) => r.companyId)) {
    const c = byId.get(companyId);
    if (!c) continue; // merged away since the last write
    const prev = prevOutreach.get(companyId);
    const stored: HumanValues = { status: (prev?.status ?? "") as HumanValues["status"], priority: prev?.priority ?? "", notes: prev?.notes ?? "", doNotContact: prev?.doNotContact ?? false };
    const next = { ...stored };
    for (const r of copies) {
      if (r.badStatus) out.warnings.push(`unknown outreach status "${r.badStatus}" for ${c.name}`);
      for (const k of Object.keys(r.human) as (keyof HumanValues)[]) if (r.human[k] !== stored[k]) (next as Record<string, unknown>)[k] = r.human[k];
    }
    const wedge = copies.map((r) => r.wedge).find((w) => w && w !== c.wedgeDraft && w !== c.wedge) ?? "";
    out.statusChanges += Number(await applyHuman(companyId, next, prev, wedge, c, asOf));
    const current = formatFixes((overridesBy.get(companyId) ?? []).map((o) => ({ kind: o.kind as Fix["kind"], value: o.value })));
    const fix = copies.map((r) => r.fix).find((f) => f !== null && f !== current);
    if (fix !== undefined && fix !== null) out.fixesApplied += await applyFixes(companyId, fix, out.warnings);
  }
  if (existing.has("Inbox")) out.inboxQueued = await queueInbox(readInbox(await sheet.read("Inbox")));
  return out;
}

type OutreachRow = typeof outreach.$inferSelect;

async function applyHuman(companyId: string, h: HumanValues, prev: OutreachRow | undefined, wedge: string, c: CompanyRow, asOf: string): Promise<boolean> {
  const d = await db();
  const changed = (prev?.status ?? "") !== h.status;
  const same = prev && !changed && prev.priority === h.priority && prev.notes === h.notes && prev.doNotContact === h.doNotContact;
  const blank = !prev && !h.status && !h.priority && !h.notes && !h.doNotContact;
  if (!same && !blank) {
    const values = { ...h, updatedAt: new Date(), ...(changed ? { statusChangedAt: new Date() } : {}) };
    await d.insert(outreach).values({ companyId, ...values }).onConflictDoUpdate({ target: outreach.companyId, set: values });
  }
  if (changed && h.status) {
    await addSignal({ companyId, type: "outreach_status_changed", date: asOf, summary: `Outreach: ${prev?.status || "none"} → ${h.status}`, detail: { from: prev?.status ?? "", to: h.status }, dedupeKey: `outreach:${companyId}:${h.status}:${asOf}` });
  }
  if (h.doNotContact && !prev?.doNotContact) {
    // nDSG: delete the contacts and every cached lookup naming people at the company; never re-add.
    await d.delete(contacts).where(eq(contacts.companyId, companyId));
    await purgeCompany(c);
  }
  // The wedge is human-owned once edited (spec §10).
  if (wedge) await d.update(companies).set({ wedge }).where(eq(companies.id, companyId));
  return changed;
}

/** The Fix cell is the whole truth for a company's overrides (except merge, which is one-shot). */
async function applyFixes(companyId: string, raw: string, warnings: string[]): Promise<number> {
  const d = await db();
  const { fixes, errors } = parseFix(raw);
  for (const e of errors) warnings.push(`unknown fix "${e}" for ${companyId}`);
  const valid: Fix[] = [];
  for (const f of fixes) {
    if (f.kind === "sector" && !(SECTORS as readonly string[]).includes(f.value)) warnings.push(`unknown sector "${f.value}" (one of ${SECTORS.join(", ")})`);
    else if (f.kind === "domain" && !normalizeDomain(f.value)) warnings.push(`not a domain: "${f.value}"`);
    else if (f.kind === "uid" && !canonicalUid(f.value)) warnings.push(`not a UID: "${f.value}"`);
    else if (f.kind === "country" && !/^[A-Za-z]{2}$/.test(f.value)) warnings.push(`country must be an ISO code like CH: "${f.value}"`);
    else valid.push(f);
  }
  const merge = valid.find((f) => f.kind === "merge");
  if (merge) {
    try {
      await mergeCompanies(companyId, merge.value);
      return 1;
    } catch (e) {
      // A typo in one Fix cell must not stop the run: report it and carry on.
      warnings.push(`merge=${merge.value} for ${companyId} failed: ${(e as Error).message.slice(0, 120)}`);
      return 0;
    }
  }
  const current = await d.select().from(overrides).where(eq(overrides.companyId, companyId));
  const wanted = new Map(valid.map((f) => [f.kind, f.value]));
  let applied = 0;
  for (const o of current) if (!wanted.has(o.kind as Fix["kind"])) await d.delete(overrides).where(eq(overrides.id, o.id));
  for (const [kind, value] of wanted) {
    const same = current.find((o) => o.kind === kind && o.value === value);
    if (same) continue;
    await d.insert(overrides).values({ companyId, kind, value }).onConflictDoUpdate({ target: [overrides.companyId, overrides.kind], set: { value, createdAt: new Date() } });
    applied++;
    // Key fixes rewrite the record itself; overrides always win over automated matches.
    try {
      if (kind === "domain") await d.update(companies).set({ domain: normalizeDomain(value), matchConfidence: "high", matchNote: "domain fixed in the Sheet" }).where(eq(companies.id, companyId));
      if (kind === "uid") await d.update(companies).set({ uid: canonicalUid(value), country: "CH", matchConfidence: "high", matchNote: "UID fixed in the Sheet" }).where(eq(companies.id, companyId));
      if (kind === "country") await d.update(companies).set({ country: value.toUpperCase() }).where(eq(companies.id, companyId));
      if (kind === "sector") await d.update(companies).set({ sector: value, sectorSource: "override" }).where(eq(companies.id, companyId));
      if (kind === "accept") await d.update(companies).set({ matchConfidence: "high", matchNote: "match accepted in the Sheet" }).where(eq(companies.id, companyId));
    } catch (e) {
      warnings.push(`fix ${kind}=${value} for ${companyId} failed (another company may hold it: use merge=<company_id>): ${(e as Error).message.slice(0, 120)}`);
    }
  }
  return applied;
}

// ---- views ----------------------------------------------------------------------------------

/** "c_00011_00050" → "11-50", "c_10001_max" → "10001+". */
const rangeLabel = (s: string | null) => {
  const r = parseEmployeeRange(s);
  return r ? (r[1] === Infinity ? `${r[0]}+` : `${r[0]}-${r[1]}`) : null;
};

const SOURCE_LABEL: Record<string, string> = { funding_tech_eu: "funding.tech.eu", startupticker: "startupticker", kapitalradar: "Kapitalradar (gazette)", manual: "manual" };

export async function buildViews(): Promise<{ view: CompanyView; manual: boolean }[]> {
  const d = await db();
  const all = await allCompanies();
  const [roundRows, contactRows, outreachRows, overrideRows] = await Promise.all([d.select().from(rounds), d.select().from(contacts), d.select().from(outreach), d.select().from(overrides)]);
  const roundsBy = Map.groupBy(roundRows, (r) => r.companyId);
  const contactsBy = Map.groupBy(contactRows, (c) => c.companyId);
  const overridesBy = Map.groupBy(overrideRows, (o) => o.companyId);
  const human = new Map(outreachRows.map((o) => [o.companyId, o]));
  return all.map((c) => {
    const rs = roundsBy.get(c.id) ?? [];
    const last = equityRounds(rs.map(toRoundFact))[0] ?? null;
    const founders = (contactsBy.get(c.id) ?? []).filter((x) => isFounderTitle(x.title ?? ""));
    const founder = founders.find((f) => f.linkedinUrl) ?? founders[0];
    const o = human.get(c.id);
    const evidence = [...new Set([c.cbUrl, ...rs.sort((a, b) => b.date.localeCompare(a.date)).map((r) => r.evidenceUrl)].filter((u): u is string => !!u))];
    return {
      manual: c.manual,
      view: {
        id: c.id,
        name: c.name,
        domain: c.domain,
        country: c.country,
        canton: c.canton,
        city: c.city,
        sector: c.sector,
        stage: last?.stage ?? null,
        lastRoundDate: last?.date ?? null,
        amountChf: last?.amountChf ?? null,
        amountSource: last ? SOURCE_LABEL[last.source] ?? last.source : null,
        totalRaisedChf: c.totalRaisedChf,
        headcount: c.headcount,
        employeesRange: rangeLabel(c.cbEmployees),
        founded: c.founded,
        runwayMonthsLeft: c.runwayMonthsLeft,
        engagementFit: c.engagementFit,
        compHint: c.compHint,
        roleAngles: c.roleAngles,
        financeCheck: c.financeCheck,
        opsCheck: c.opsCheck,
        score: c.score,
        state: c.state,
        closeReason: c.closeReason,
        flags: c.flags,
        wedge: c.wedge ?? c.wedgeDraft,
        founderName: founder?.name ?? null,
        founderLinkedin: founder?.linkedinUrl ?? null,
        evidence,
        firstSeen: c.firstSeen.toISOString().slice(0, 10),
        lastChange: c.lastChange?.toISOString().slice(0, 10) ?? null,
        human: { status: (o?.status ?? "") as CompanyView["human"]["status"], priority: o?.priority ?? "", notes: o?.notes ?? "", doNotContact: o?.doNotContact ?? false },
        fix: formatFixes((overridesBy.get(c.id) ?? []).map((x) => ({ kind: x.kind as Fix["kind"], value: x.value }))),
      },
    };
  });
}

// ---- digest ---------------------------------------------------------------------------------

/** Spec §6: the digest is built from this week's signals, limited to recent business dates. */
export async function digestRows(asOf: string): Promise<Cell[][]> {
  const d = await db();
  const since = new Date(`${addDays(asOf, -7)}T00:00:00Z`);
  const rows = await d
    .select({ s: signals, name: companies.name, state: companies.state })
    .from(signals)
    .innerJoin(companies, eq(companies.id, signals.companyId))
    .where(and(gte(signals.createdAt, since), gte(signals.date, addDays(asOf, -45))));
  return rows
    .sort((a, b) => b.s.date.localeCompare(a.s.date))
    .map(({ s, name, state }) => {
      const check = s.type === "job_posting" ? roleCheckOf(s.detail) : null;
      const summary = check?.status === "gone" ? `Role closed: ${openRoleTitle(s.summary)} (${check.reason})` : s.summary;
      return [s.date, name, s.type, summary, s.evidenceUrl ?? "", state, s.companyId];
    });
}

/** Outreach counts this month (spec §1 success metric). */
export async function monthMetrics(asOf: string): Promise<string> {
  const d = await db();
  const rows = await d.select({ detail: signals.detail }).from(signals).where(and(eq(signals.type, "outreach_status_changed"), gte(signals.date, `${monthKey(asOf)}-01`)));
  const n = (s: string) => rows.filter((r) => (r.detail as { to?: string }).to === s).length;
  return `${monthKey(asOf)}: contacted ${n("contacted")}, replied ${n("replied")}, calls ${n("call")}, in conversation ${n("in_conversation")}`;
}

// ---- write ----------------------------------------------------------------------------------

export async function tabContents(asOf: string): Promise<Map<Tab, Cell[][]>> {
  const views = await buildViews();
  const byTab = new Map<Tab, CompanyView[]>(COMPANY_TABS.map((t) => [t, []]));
  for (const { view, manual } of views) byTab.get(tabFor(view, manual))!.push(view);
  const out = new Map<Tab, Cell[][]>();
  for (const [tab, list] of byTab) out.set(tab, [[...COMPANY_COLUMNS], ...list.sort(sortForTab).map(companyRow)]);
  out.set("New this week", [[await monthMetrics(asOf)], [], [...DIGEST_COLUMNS], ...(await digestRows(asOf))]);
  const d = await db();
  const posts = await d.select({ companyId: signals.companyId, summary: signals.summary, date: signals.date, detail: signals.detail, evidenceUrl: signals.evidenceUrl }).from(signals).where(eq(signals.type, "job_posting"));
  const postsByCompany = Map.groupBy(posts, (p) => p.companyId);
  out.set("Focus", focusRows(views.map(({ view, manual }) => ({ view, manual, openRole: pickOpenRole(postsByCompany.get(view.id) ?? []) })), asOf));
  const open = await d.select().from(inbox).where(isNull(inbox.processedAt));
  out.set("Inbox", [[...INBOX_COLUMNS], ...open.map((r) => [r.input, r.note, r.error ? `error: ${r.error}` : "queued"])]);
  return out;
}

/**
 * Create missing tabs, and (re)format a company tab whenever its header differs from the current
 * layout (new tab, or columns added in code): unhide all, hide company_id, move the status
 * dropdown. A tab already on the current layout is left alone, so columns you hid stay hidden.
 */
async function ensureTabs(sheet: SheetClient): Promise<void> {
  const have = await sheet.tabs();
  const missing = TABS.filter((t) => !have.some((h) => h.title === t));
  // New tabs start 26 columns wide; company tabs need room for company_id before it can be hidden.
  if (missing.length) {
    await sheet.batchUpdate(
      missing.map((title) => ({
        // Focus is the working view: always the first tab.
        addSheet: { properties: { title, ...(title === "Focus" ? { index: 0 } : {}), gridProperties: { frozenRowCount: title === "New this week" ? 3 : 1, columnCount: Math.max(26, COMPANY_COLUMNS.length) } } },
      })),
    );
  }
  const tabs = await sheet.tabs();
  const requests: object[] = [];
  const layouts: [readonly string[], readonly string[]][] = [
    [COMPANY_TABS, COMPANY_COLUMNS],
    [["Focus"], FOCUS_COLUMNS],
  ];
  for (const [names, columns] of layouts) for (const t of tabs.filter((t) => names.includes(t.title))) {
    const header = (await sheet.read(t.title))[0] ?? [];
    if (header.join("\u0000") === columns.join("\u0000")) continue;
    const width = columns.length;
    const idCol = columns.indexOf("company_id");
    const statusCol = columns.indexOf("Outreach status");
    const cols = (start: number, end: number) => ({ sheetId: t.sheetId, dimension: "COLUMNS", startIndex: start, endIndex: end });
    requests.push(
      { appendDimension: { sheetId: t.sheetId, dimension: "COLUMNS", length: 2 } }, // room for the wider layout
      { updateDimensionProperties: { range: cols(0, width), properties: { hiddenByUser: false }, fields: "hiddenByUser" } },
      { updateDimensionProperties: { range: cols(idCol, idCol + 1), properties: { hiddenByUser: true }, fields: "hiddenByUser" } },
      { setDataValidation: { range: { sheetId: t.sheetId, startRowIndex: 1, startColumnIndex: 0, endColumnIndex: width } } }, // clear old dropdowns
      {
        setDataValidation: {
          range: { sheetId: t.sheetId, startRowIndex: 1, startColumnIndex: statusCol, endColumnIndex: statusCol + 1 },
          rule: { condition: { type: "ONE_OF_LIST", values: OUTREACH_STATUSES.filter(Boolean).map((v) => ({ userEnteredValue: v })) }, strict: false, showCustomUi: true },
        },
      },
    );
  }
  await sheet.batchUpdate(requests);
}

export async function writeSheet(sheet: SheetClient, asOf: string): Promise<void> {
  await ensureTabs(sheet);
  // Rows you typed into the Inbox during the run are queued now, so the rewrite keeps them.
  await queueInbox(readInbox(await sheet.read("Inbox")));
  for (const [tab, rows] of await tabContents(asOf)) await sheet.replace(tab, rows);
}

/**
 * Take in your edits and put them back on every tab straight away. A company can sit in two tabs,
 * and a copy still showing the old value would read as a new edit next run and undo this one. So
 * the read and the rewrite stay together, even if a later step of the run fails.
 */
export async function takeHumanEdits(sheet: SheetClient, asOf: string): Promise<ReadBackResult> {
  const result = await readBack(sheet, asOf);
  await writeSheet(sheet, asOf);
  return result;
}

const csvCell = (c: Cell) => {
  // Third-party text (company and founder names, model wedges) must never run as a spreadsheet formula.
  const s = typeof c === "string" && /^[=+\-@\t\r]/.test(c) ? `'${c}` : String(c);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Local fallback: one CSV per tab in .data/export (gitignored: it holds names). */
export async function exportCsv(asOf: string, dir = ".data/export"): Promise<string[]> {
  mkdirSync(dir, { recursive: true });
  const files: string[] = [];
  for (const [tab, rows] of await tabContents(asOf)) {
    const file = `${dir}/${tab.replace(/\s+/g, "-").toLowerCase()}.csv`;
    writeFileSync(file, "﻿" + rows.map((r) => r.map(csvCell).join(",")).join("\n") + "\n");
    files.push(file);
  }
  return files;
}
