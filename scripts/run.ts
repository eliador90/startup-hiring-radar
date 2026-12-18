// The pipeline (spec §6): read back → collect → resolve/classify → inbox → evaluate → check →
// enrich → evaluate → sync. One entry point for every cadence:
//
//   npm run daily    -- [--dry-run] [--limit N]   Kapitalradar + Inbox + free checks
//   npm run weekly   -- [--dry-run]               funding.tech.eu sweep + enrichment + digest
//   npm run monthly  -- [--dry-run]               re-check active companies
//   npm run backfill -- [--dry-run] [--months 12] 12-month backfill; never spends Apollo credits
//   [--countries CH,LI] limits the funding.tech.eu sweep (ISO codes from config/radar.json)
//
// --dry-run: no Sheet reads or writes (CSV export instead) and no paid calls. The database is still
// written: it is this pipeline's own idempotent record. A failed or capped run exits 1, so the
// GitHub workflow emails the repo owner; the Sheet keeps its last good state plus your edits.
import { and, eq, gte, isNotNull, sql } from "drizzle-orm";
import { closeDb, db, migrateDb, usingLocalDb } from "../db/client";
import { companies, runs, signals } from "../db/schema";
import { config, countryMode, coveredCountries } from "../lib/config";
import { addMonths, addDays, monthKey, zurichDate } from "../lib/domain/basics";
import { RUN_KINDS, type RunKind } from "../lib/domain/vocab";
import { CreditGuard } from "../lib/sources/apollo";
import { PERSON_DATA_NAMESPACES, purgeOlderThan } from "../lib/pipeline/cache";
import { enrich, freeChecks, remoteChecks, xrayChecks, type CheckContext } from "../lib/pipeline/checks";
import { classifier } from "../lib/pipeline/classify";
import { cachedFteCompany, collectFte, collectKapitalradar, fteObservation } from "../lib/pipeline/collect";
import { evaluateAll } from "../lib/pipeline/evaluate-all";
import { processInbox } from "../lib/pipeline/inbox";
import { researchChecks } from "../lib/pipeline/research";
import { roleChecks } from "../lib/pipeline/roles";
import { classifyWithClaude, emptyIngestStats, ingest } from "../lib/pipeline/ingest";
import { allCompanies, isInPlay, trackedUids, type Observation } from "../lib/pipeline/store";
import { sheetForRun } from "../lib/sheet/google";
import { exportCsv, takeHumanEdits, writeSheet } from "../lib/sheet/sync";

const argv = process.argv.slice(2);
const kind = argv[0] as RunKind;
if (!RUN_KINDS.includes(kind)) {
  console.error(`usage: tsx scripts/run.ts <${RUN_KINDS.join("|")}> [--dry-run] [--limit N] [--months N]`);
  process.exit(2);
}
const flag = (name: string) => argv.includes(name);
const opt = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const dryRun = flag("--dry-run");
/** Spec §11: cached lookups naming people are kept at most this long. */
const PERSON_DATA_RETENTION_DAYS = 90;
const limit = opt("--limit") ? Number(opt("--limit")) : Infinity;

const { radar: cfg, warm, profileSource } = config();
const asOf = zurichDate(new Date());
const log = (s: string) => console.log(s);
const errors: string[] = [];
const skipped: string[] = [];
const counts: Record<string, number> = {};

await migrateDb();
const d = await db();
const [run] = await d.insert(runs).values({ kind, dryRun }).returning();
log(`[run] ${kind} ${asOf}${dryRun ? " (dry run)" : ""}; database: ${usingLocalDb() ? "local PGlite (.data/pglite)" : "Neon"}; profile: ${profileSource}`);
if (profileSource === "none") skipped.push("profile (no config/profile.json or RADAR_PROFILE): generic defaults from config/radar.json");

const env = (k: string) => process.env[k]?.trim() || null;
const { sheet, skipped: sheetSkipped } = sheetForRun({ serviceAccountJson: env("GOOGLE_SERVICE_ACCOUNT_JSON"), sheetId: env("SHEET_ID") }, dryRun);
if (sheetSkipped) skipped.push(sheetSkipped);

let failed = false;
// Outside the try: paid calls are recorded even when the run dies later (monthly cap stays exact).
let guard: CreditGuard | null = null;
try {
  const purged = await purgeOlderThan(PERSON_DATA_NAMESPACES, PERSON_DATA_RETENTION_DAYS);
  if (purged) counts.cache_purged = purged;
  // States at run start, so the digest shows one change per run, not every intermediate pass.
  const statesBefore = new Map((await allCompanies()).map((c) => [c.id, c.state]));
  // 1. Human columns first, so this run's evaluation sees your latest statuses and fixes.
  // A dry run has no Sheet (sheetForRun), so it never takes in edits it would not write back.
  if (sheet) {
    const rb = await takeHumanEdits(sheet, asOf);
    Object.assign(counts, { status_changes: rb.statusChanges, fixes_applied: rb.fixesApplied, inbox_queued: rb.inboxQueued });
    for (const w of rb.warnings) errors.push(`sheet: ${w}`);
  }

  // 2. Collect.
  const observations: Observation[] = [];
  const krUrl = env("KAPITALRADAR_DATABASE_URL");
  // Kapitalradar reads the Swiss gazette: only when Switzerland is covered.
  if ((kind === "daily" || kind === "backfill" || kind === "monthly") && countryMode(cfg, "CH") !== "off") {
    if (!krUrl) skipped.push("Kapitalradar (KAPITALRADAR_DATABASE_URL not set)");
    else {
      const since = kind === "backfill" ? addMonths(asOf, -Number(opt("--months") ?? cfg.sources.backfillMonths)) : addDays(asOf, -(kind === "monthly" ? cfg.sources.monthlyKapitalradarLookbackDays : cfg.sources.kapitalradarLookbackDays));
      const kr = await collectKapitalradar(krUrl, since, await trackedUids(), cfg, log);
      observations.push(...kr.observations);
      Object.assign(counts, kr.counts);
      if (kr.counts.kr_increases === 0) errors.push(`anomaly: Kapitalradar returned no capital increases since ${since}`);
    }
  }
  const countries = opt("--countries")?.split(",") ?? coveredCountries(cfg);
  if (kind === "weekly" || kind === "backfill") {
    const from = kind === "backfill" ? addMonths(asOf, -Number(opt("--months") ?? cfg.sources.backfillMonths)) : addDays(asOf, -cfg.sources.weeklyLookbackDays);
    const fte = await collectFte(cfg, countries, from, asOf, log);
    observations.push(...fte.observations);
    Object.assign(counts, fte.counts);
    errors.push(...fte.errors);
    if (countries.includes("CH") && !fte.counts.fte_rounds_CH) errors.push(`anomaly: funding.tech.eu returned no Swiss rounds since ${from} (API change?)`);
  }
  if (kind === "monthly") {
    // New rounds of known companies: re-read their funding.tech.eu pages.
    for (const c of (await allCompanies()).filter((c) => c.fteId && isInPlay(c))) observations.push(fteObservation(await cachedFteCompany(c.fteId!), [], cfg));
  }

  // 3. Resolve and store (sector from source tags for now).
  const stats = emptyIngestStats();
  let i = 0;
  for (const o of observations.slice(0, limit)) {
    try {
      await ingest(o, stats);
    } catch (e) {
      errors.push(`ingest ${o.name}: ${(e as Error).message.slice(0, 200)}`);
    }
    if (++i % 25 === 0) log(`[ingest] ${i}/${Math.min(observations.length, limit)}`);
  }
  Object.assign(counts, { observations: observations.length, companies_new: stats.new, companies_updated: stats.updated, rounds_new: stats.newRounds, low_confidence: stats.lowConfidence });

  // 4. Inbox (manual adds).
  const ib = await processInbox(stats, log);
  Object.assign(counts, { inbox_processed: ib.processed, inbox_failed: ib.failed });

  // 5. Evaluate; remote-first check abroad (when configured); then Claude classifies only the
  //    companies still in play, so closed ones cost no classification.
  await evaluateAll(cfg, warm, asOf);
  counts.remote_checks = await remoteChecks(await allCompanies(), { cfg, asOf, log });
  if (counts.remote_checks) await evaluateAll(cfg, warm, asOf);
  const cls = classifier({ cap: cfg.caps.classificationsPerRun });
  if (cls.disabledReason) skipped.push(`Claude classifier (${cls.disabledReason}): sector from source tags`);
  await classifyWithClaude(await allCompanies(), cls);
  if (cls.disabledReason && cls.stats.claude) errors.push(`classifier stopped: ${cls.disabledReason}`);
  Object.assign(counts, { classify_claude: cls.stats.claude, classify_cached: cls.stats.cached, classify_rules_fallback: cls.stats.rules, classify_errors: cls.stats.errors });
  if (cls.stats.errors) errors.push(`${cls.stats.errors} classification(s) failed and used the rules mapping (retried next run)`);

  // 6. Check, enrich, evaluate.
  Object.assign(counts, prefixed("state_", await evaluateAll(cfg, warm, asOf)));
  const apolloKey = env("APOLLO_API_KEY");
  if (!apolloKey) skipped.push("Apollo checks and enrichment (APOLLO_API_KEY not set)");
  const searchKey = env("SEARCH_API_KEY");
  if (!searchKey) skipped.push("X-ray fallback (SEARCH_API_KEY not set)");
  const monthStart = new Date(`${monthKey(asOf)}-01T00:00:00Z`);
  const [{ used }] = (await d.select({ used: sql<number>`coalesce(sum(${runs.apolloPaidCalls}), 0)::int` }).from(runs).where(gte(runs.startedAt, monthStart))) as [{ used: number }];
  // Spec §13: no Apollo credits before you reviewed the list; backfill, daily and dry runs never pay.
  const paidBlocked = dryRun ? "dry run" : kind === "backfill" || kind === "daily" ? `${kind} run` : env("APOLLO_PAID_CALLS") !== "1" ? 'APOLLO_PAID_CALLS is not "1"' : null;
  if (apolloKey && paidBlocked) skipped.push(`paid Apollo calls (${paidBlocked})`);
  guard = new CreditGuard(cfg.caps.apolloPaidCallsPerRun, Math.max(0, cfg.caps.apolloPaidCallsPerMonth - used), !paidBlocked);
  const ctx: CheckContext = { cfg, apolloKey, searchKey, guard, asOf, recheckOlderThanDays: kind === "monthly" ? cfg.checks.monthlyRecheckAfterDays : null, log, errors };

  // Monthly: re-enrich only when something changed, i.e. a new round since the last enrichment.
  const stale = new Set<string>();
  if (kind === "monthly" && !paidBlocked) {
    const rows = await d
      .selectDistinct({ id: companies.id })
      .from(companies)
      .innerJoin(signals, eq(signals.companyId, companies.id))
      .where(and(isNotNull(companies.enrichedAt), sql`${signals.type} in ('round_announced','capital_increase')`, sql`${signals.createdAt} > ${companies.enrichedAt}`));
    for (const r of rows) stale.add(r.id);
    counts.re_enrich = stale.size;
  }
  counts.free_checks = await freeChecks(await allCompanies(), ctx);
  // Web research: finance/ops leader, founder, status (the Apollo-free check), then X-ray as second check.
  const research = await researchChecks(await allCompanies(), ctx);
  counts.researched = research.researched;
  if (research.stopped && research.researched) errors.push(`research stopped: ${research.stopped}`);
  else if (research.stopped) skipped.push(`web research (${research.stopped})`);
  // Research only proposes a role: the employer's own job board or ad decides whether it is open.
  Object.assign(counts, prefixed("roles_", { ...(await roleChecks(await allCompanies(), ctx)) }));
  counts.xray_queries = await xrayChecks(await allCompanies(), ctx);
  if (!paidBlocked) {
    Object.assign(counts, prefixed("state_", await evaluateAll(cfg, warm, asOf)));
    const en = await enrich(await allCompanies(), ctx, stale);
    counts.enriched = en.enriched;
    if (en.capHit) errors.push(`credit guard: ${en.capHit} (run stopped spending; rest waits for the next run)`);
  }
  Object.assign(counts, prefixed("state_", await evaluateAll(cfg, warm, asOf, statesBefore)));

  // 7. Sync.
  if (sheet) await writeSheet(sheet, asOf);
  else for (const f of await exportCsv(asOf)) log(`[export] ${f}`);
} catch (e) {
  failed = true;
  errors.push(`fatal: ${(e as Error).stack ?? String(e)}`);
}

const apolloPaidCalls = guard?.used ?? 0;
await d
  .update(runs)
  .set({ status: failed || errors.length ? "failed" : "succeeded", finishedAt: new Date(), counts, errors, skipped, apolloPaidCalls })
  .where(eq(runs.id, run!.id));
log(`[run] counts ${JSON.stringify(counts)}; Apollo paid calls ${apolloPaidCalls}`);
for (const s of skipped) log(`[run] skipped: ${s}`);
for (const e of errors) console.error(`[run] error: ${e}`);
log(`[run] ${failed ? "FAILED" : errors.length ? `finished with ${errors.length} error(s)` : "ok"}`);
await closeDb();
process.exit(failed || errors.length ? 1 : 0);

function prefixed(prefix: string, o: Record<string, number>) {
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [prefix + k, v]));
}
