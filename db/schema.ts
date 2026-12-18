// Spec §2: Postgres is the system of record, the Sheet is the working view. Machine fields on
// `companies` are rewritten by every evaluation; human fields live in `outreach` and `overrides`
// and are only written from the Sheet read-back.
import { sql } from "drizzle-orm";
import { bigint, boolean, date, index, integer, jsonb, pgTable, primaryKey, real, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { JobSignals } from "../lib/domain/evaluate";
import type { FilterName, FilterOutcome } from "../lib/domain/vocab";

const ts = (name: string) => timestamp(name, { withTimezone: true });
const textArray = (name: string) => text(name).array().notNull().default(sql`'{}'::text[]`);

export const companies = pgTable(
  "companies",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Keys (spec §9): Zefix UID for CH, register number or domain for LI, domain / source id elsewhere.
    uid: text("uid"),
    liRegister: text("li_register"),
    domain: text("domain"),
    fteId: text("fte_id"),
    name: text("name").notNull(),
    country: text("country"),
    canton: text("canton"),
    city: text("city"),
    description: text("description"),
    founded: integer("founded"),
    /** Sector tags as the source gave them (classifier input). */
    sourceSectors: textArray("source_sectors"),
    sector: text("sector"),
    sectorSource: text("sector_source"), // claude | rules | override
    ventureStyle: boolean("venture_style").notNull().default(true),
    treasuryComplexity: boolean("treasury_complexity").notNull().default(false),
    /** Classifier view from the description. The website check is stored separately below. */
    remoteFirst: boolean("remote_first").notNull().default(false),
    /** Remote-first phrase found on the website or careers pages (null = none found). */
    remoteEvidence: text("remote_evidence"),
    remoteCheckedAt: ts("remote_checked_at"),
    investors: textArray("investors"),
    headcount: integer("headcount"),
    headcountSource: text("headcount_source"),
    enrichedAt: ts("enriched_at"),
    apolloOrgId: text("apollo_org_id"),
    /** Crunchbase facts (from the review; no API in the scheduled runs). Range like "11-50". */
    cbUrl: text("cb_url"),
    cbEmployees: text("cb_employees"),
    cbFundingTotalUsd: bigint("cb_funding_total_usd", { mode: "number" }),
    /** operating | was_acquired | closed | ipo */
    cbStatus: text("cb_status"),
    cbCheckedAt: ts("cb_checked_at"),
    /** Web research (lib/pipeline/research.ts): status found online, a short note, when it ran. */
    webStatus: text("web_status"),
    researchNotes: text("research_notes"),
    researchedAt: ts("researched_at"),
    linkedinUrl: text("linkedin_url"),
    kapitalradarTier: text("kapitalradar_tier"),
    sources: textArray("sources"),
    matchConfidence: text("match_confidence").notNull().default("high"),
    matchNote: text("match_note"),
    manual: boolean("manual").notNull().default(false),
    manualNote: text("manual_note"),
    // Evaluation (machine-owned, rewritten every run)
    state: text("state").notNull().default("candidate"),
    closeReason: text("close_reason"),
    flags: textArray("flags"),
    filters: jsonb("filters").$type<Partial<Record<FilterName, FilterOutcome>>>().notNull().default({}),
    roleAngles: textArray("role_angles"),
    engagementFit: textArray("engagement_fit"),
    compHint: text("comp_hint"),
    score: real("score").notNull().default(0),
    scoreParts: jsonb("score_parts").$type<Record<string, number>>().notNull().default({}),
    runwayMonthsLeft: real("runway_months_left"),
    totalRaisedChf: bigint("total_raised_chf", { mode: "number" }),
    financeCheck: text("finance_check"),
    opsCheck: text("ops_check"),
    peopleCheckedAt: ts("people_checked_at"),
    xrayDoneAt: ts("xray_done_at"),
    jobs: jsonb("jobs").$type<JobSignals | null>(),
    jobsCheckedAt: ts("jobs_checked_at"),
    /** Drafted once by the classifier; `wedge` (human) wins once you edit it in the Sheet. */
    wedgeDraft: text("wedge_draft"),
    wedge: text("wedge"),
    classificationHash: text("classification_hash"),
    firstSeen: ts("first_seen").notNull().defaultNow(),
    lastChecked: ts("last_checked"),
    lastChange: ts("last_change"),
  },
  (t) => [
    uniqueIndex("companies_uid").on(t.uid),
    uniqueIndex("companies_domain").on(t.domain),
    uniqueIndex("companies_fte_id").on(t.fteId),
    index("companies_state").on(t.state),
  ],
);

export const rounds = pgTable(
  "rounds",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    date: date("date").notNull(),
    amount: bigint("amount", { mode: "number" }),
    currency: text("currency"),
    amountChf: bigint("amount_chf", { mode: "number" }),
    stage: text("stage").notNull(),
    source: text("source").notNull(),
    /** Stable id inside the source (deal id, publication id): the idempotency key. */
    sourceRef: text("source_ref").notNull(),
    confidence: text("confidence").notNull(),
    evidenceUrl: text("evidence_url"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("rounds_source_ref").on(t.source, t.sourceRef), index("rounds_company").on(t.companyId)],
);

export const signals = pgTable(
  "signals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    /** Business date of the change (round date, check date). */
    date: date("date").notNull(),
    summary: text("summary").notNull(),
    detail: jsonb("detail").notNull().default({}),
    evidenceUrl: text("evidence_url"),
    /** One signal per real change, however often a run repeats. */
    dedupeKey: text("dedupe_key").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("signals_dedupe").on(t.dedupeKey), index("signals_created").on(t.createdAt)],
);

/** One row per check. Titles only, never profiles (spec §11). */
export const peopleChecks = pgTable(
  "people_checks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(), // finance | ops
    source: text("source").notNull(), // apollo | xray
    result: text("result").notNull(),
    profileCount: integer("profile_count"),
    matchingTitles: textArray("matching_titles"),
    evidenceUrl: text("evidence_url"),
    checkedAt: ts("checked_at").notNull().defaultNow(),
  },
  (t) => [index("people_checks_company").on(t.companyId, t.checkedAt)],
);

/** Minimal business-role contacts (spec §11). Deleted, and never re-added, on do-not-contact. */
export const contacts = pgTable(
  "contacts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    title: text("title"),
    linkedinUrl: text("linkedin_url"),
    email: text("email"),
    source: text("source").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("contacts_company_name").on(t.companyId, t.name)],
);

/** Human-owned columns read back from the Sheet (spec §10). */
export const outreach = pgTable("outreach", {
  companyId: uuid("company_id")
    .primaryKey()
    .references(() => companies.id, { onDelete: "cascade" }),
  status: text("status").notNull().default(""),
  priority: text("priority").notNull().default(""),
  notes: text("notes").notNull().default(""),
  doNotContact: boolean("do_not_contact").notNull().default(false),
  statusChangedAt: ts("status_changed_at"),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

/** Manual corrections (spec §9). Overrides always win over automated matches. */
export const overrides = pgTable(
  "overrides",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(), // domain | uid | sector | exclude | accept | merge
    value: text("value").notNull().default(""),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("overrides_company_kind").on(t.companyId, t.kind)],
);

/** Manual adds from the Sheet's Inbox tab (spec §5). */
export const inbox = pgTable(
  "inbox",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    input: text("input").notNull(),
    note: text("note").notNull().default(""),
    receivedAt: ts("received_at").notNull().defaultNow(),
    processedAt: ts("processed_at"),
    companyId: uuid("company_id").references(() => companies.id, { onDelete: "set null" }),
    error: text("error"),
  },
  (t) => [uniqueIndex("inbox_input").on(t.input)],
);

export const runs = pgTable("runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  kind: text("kind").notNull(),
  dryRun: boolean("dry_run").notNull().default(false),
  status: text("status").notNull().default("running"), // running | succeeded | failed
  startedAt: ts("started_at").notNull().defaultNow(),
  finishedAt: ts("finished_at"),
  counts: jsonb("counts").$type<Record<string, number>>().notNull().default({}),
  apolloPaidCalls: integer("apollo_paid_calls").notNull().default(0),
  errors: jsonb("errors").$type<string[]>().notNull().default([]),
  skipped: jsonb("skipped").$type<string[]>().notNull().default([]),
});

/** Input-hash cache for every external call and classification (spec §6: re-runs cost nothing). */
export const cache = pgTable(
  "cache",
  {
    namespace: text("namespace").notNull(),
    key: text("key").notNull(),
    value: jsonb("value").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.namespace, t.key] })],
);
