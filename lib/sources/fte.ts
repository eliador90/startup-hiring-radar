// Tech.eu Funding Explorer (funding.tech.eu): keyless JSON API, CC BY 4.0 (cite "Tech.eu Funding
// Explorer" with the page link, which every round keeps as evidence). Limits: 120/min, 600/h,
// 2000/day per IP; we stay at ~1 request/s. Docs: https://funding.tech.eu/api-docs
import { z } from "zod";
import { fetchJson } from "./http";

const BASE = "https://funding.tech.eu/api/v1";
const INTERVAL_MS = 1100;

const roundSchema = z.object({
  id: z.string(),
  pageUrl: z.string(),
  date: z.string(),
  stage: z.string().nullable(),
  rawRoundType: z.string().nullable().optional(),
  amountEur: z.number().nullable(),
  amountNative: z.number().nullable(),
  currency: z.string().nullable(),
  company: z.object({
    id: z.string(),
    name: z.string(),
    country: z.string().nullable(),
    pageUrl: z.string(),
    city: z.string().nullable(),
    founded: z.number().nullable(),
    sectors: z.array(z.string()).nullable(),
  }),
  investors: z.array(z.string()).nullable(),
  confidence: z.string().nullable().optional(),
});
export type FteRound = z.infer<typeof roundSchema>;

const pageSchema = z.object({ data: z.array(z.unknown()), nextCursor: z.string().nullable().optional() });

/** Every round for a country in [from, to], newest first. Malformed rows throw (schema drift is loud). */
export async function listRounds(q: { country: string; from: string; to?: string; minAmountEur?: number }): Promise<FteRound[]> {
  const out: FteRound[] = [];
  let after: string | null | undefined;
  for (let page = 0; page < 200; page++) {
    const p = new URLSearchParams({ country: q.country, from: q.from, limit: "100" });
    if (q.to) p.set("to", q.to);
    if (q.minAmountEur) p.set("minAmount", String(q.minAmountEur));
    if (after) p.set("after", after);
    const body = pageSchema.parse(await fetchJson(`${BASE}/rounds?${p}`, { minIntervalMs: INTERVAL_MS }));
    out.push(...body.data.map((r) => roundSchema.parse(r)));
    after = body.nextCursor;
    if (!after || body.data.length === 0) return out;
  }
  throw new Error(`funding.tech.eu: more than 200 pages for ${q.country} from ${q.from}; narrow the window`);
}

const companySchema = z.object({
  id: z.string(),
  canonicalUrl: z.string().optional(),
  name: z.string(),
  description: z.string().nullable().optional(),
  website: z.string().nullable().optional(),
  country: z.string().nullable(),
  city: z.string().nullable(),
  founded: z.number().nullable(),
  sectors: z.array(z.string()).nullable(),
  totalEur: z.number().nullable().optional(),
  rounds: z
    // Some company pages list a round without a date (seen 2026-11-02); collect.ts handles it.
    .array(z.object({ id: z.string(), url: z.string(), date: z.string().nullable(), stage: z.string().nullable(), amountEur: z.number().nullable(), investors: z.array(z.string()).nullable().optional() }))
    .nullable(),
  investors: z.array(z.string()).nullable().optional(),
  founders: z.array(z.unknown()).nullable().optional(),
});
export type FteCompany = z.infer<typeof companySchema>;

export async function getCompany(id: string): Promise<FteCompany> {
  return companySchema.parse(await fetchJson(`${BASE}/companies/${encodeURIComponent(id)}`, { minIntervalMs: INTERVAL_MS }));
}

/** Founder names when the source lists them as strings or { name } objects. */
export const founderNames = (c: FteCompany): string[] =>
  (c.founders ?? []).map((f) => (typeof f === "string" ? f : typeof f === "object" && f && "name" in f ? String((f as { name: unknown }).name) : "")).filter(Boolean);
