// Kapitalradar's current release, read-only (spec §4): capital increases scored "likely financing"
// and startupticker confirmations. This repo never writes there and never imports its code; the
// role needs SELECT on releases, current_release, events, company_names, assessments,
// confirmations, company_sources and publications(id, publication_number).
import { neon } from "@neondatabase/serverless";
import { z } from "zod";

const s = z.string();
const ns = z.string().nullable();

const increaseRow = z.object({ uid: s, published_at: s, publication_id: s, tier: s, canton: ns, purpose: ns, legal_form: ns, name: ns, founded_on: ns });
const confirmationRow = z.object({ uid: s, source_url: s, published_at: s, stated_amount: ns, stated_currency: ns, stage: ns });

export interface KrIncrease {
  uid: string;
  name: string | null;
  publishedAt: string;
  publicationId: string;
  canton: string | null;
  purpose: string | null;
  legalForm: string | null;
  tier: string;
  foundedOn: string | null;
}

export interface KrConfirmation {
  uid: string;
  sourceUrl: string;
  publishedAt: string;
  statedAmount: number | null;
  statedCurrency: string | null;
  stage: string | null;
}

export interface KrSnapshot {
  releaseId: string;
  snapshotDate: string;
  increases: KrIncrease[];
  confirmations: KrConfirmation[];
}

/**
 * Likely financings published since `since`, plus every capital increase of `trackedUids`
 * (change detection on companies we already know), with accepted confirmations for all of them.
 */
export async function readKapitalradar(url: string, since: string, trackedUids: readonly string[]): Promise<KrSnapshot> {
  const sql = neon(url);
  const rel = z
    .array(z.object({ id: s, snapshot_date: s }))
    .parse(await sql.query(`select r.id, r.snapshot_date::text as snapshot_date from current_release c join releases r on r.id = c.release_id where c.id = 1`))[0];
  if (!rel) throw new Error("Kapitalradar has no current release");
  const rows = z.array(increaseRow).parse(
    await sql.query(
      `select e.company_uid as uid, e.published_at::text as published_at, e.publication_id, a.tier::text as tier,
              e.payload->>'canton' as canton, e.payload->>'purpose' as purpose, e.payload->>'legalForm' as legal_form,
              (select n.name from company_names n where n.release_id = e.release_id and n.company_uid = e.company_uid
                 order by n.published_at desc limit 1) as name,
              cs.founded_on::text as founded_on
         from events e
         join assessments a on a.release_id = e.release_id and a.event_id = e.id
         left join company_sources cs on cs.company_uid = e.company_uid
        where e.release_id = $1 and e.type = 'capital_change' and e.published_at >= $2
          and (a.tier = 'likely_financing' or e.company_uid = any($3))
          and not exists (
            select 1 from events c join publications p on p.id = e.publication_id
             where c.release_id = e.release_id and c.type = 'cancellation' and c.cancels_publication_number = p.publication_number)`,
      [rel.id, since, trackedUids],
    ),
  );
  const increases: KrIncrease[] = rows.map((r) => ({
    uid: r.uid,
    name: r.name,
    publishedAt: r.published_at,
    publicationId: r.publication_id,
    canton: r.canton,
    purpose: r.purpose,
    legalForm: r.legal_form,
    tier: r.tier,
    foundedOn: r.founded_on,
  }));
  const uids = [...new Set(increases.map((i) => i.uid))];
  const conf = uids.length
    ? z.array(confirmationRow).parse(
        await sql.query(
          `select company_uid as uid, source_url, published_at::text as published_at, stated_amount::text as stated_amount, stated_currency, stage
             from confirmations
            where release_id = $1 and company_uid = any($2) and event_match = 'accepted'
              and (match_confidence = 'high' or reviewed_at is not null)`,
          [rel.id, uids],
        ),
      )
    : [];
  return {
    releaseId: rel.id,
    snapshotDate: rel.snapshot_date,
    increases,
    confirmations: conf.map((c) => ({
      uid: c.uid,
      sourceUrl: c.source_url,
      publishedAt: c.published_at,
      statedAmount: c.stated_amount === null ? null : Number(c.stated_amount),
      statedCurrency: c.stated_currency,
      stage: c.stage,
    })),
  };
}

/** Public Kapitalradar company page (evidence link). */
export const kapitalradarUrl = (uid: string) => `https://kapitalradar.vercel.app/c/${uid}`;
