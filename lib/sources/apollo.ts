// Apollo REST (spec §4, §8). People API Search costs 0 credits (docs, 2026-11) but returns titles
// and first names only; organization enrichment costs 1 credit; job postings are treated as paid
// until the step-5 test measures them. Every paid call goes through the CreditGuard first.
import { z } from "zod";
import type { JobSignals } from "../domain/evaluate";
import { fetchJson, politeFetch } from "./http";

const BASE = "https://api.apollo.io/api/v1";
const INTERVAL_MS = 700;

export class CreditCapError extends Error {}

/** Hard caps per run and per calendar month (spec §12). Stops loudly; never overspends. */
export class CreditGuard {
  used = 0;
  constructor(
    private readonly perRun: number,
    private readonly monthRemaining: number,
    private readonly paidCallsEnabled: boolean,
  ) {}
  spend(what: string): void {
    if (!this.paidCallsEnabled) throw new CreditCapError(`paid Apollo call (${what}) blocked: APOLLO_PAID_CALLS is not "1"`);
    if (this.used >= this.perRun) throw new CreditCapError(`Apollo per-run cap (${this.perRun}) reached before ${what}`);
    if (this.used >= this.monthRemaining) throw new CreditCapError(`Apollo monthly cap reached before ${what}`);
    this.used++;
  }
}

const headers = (key: string) => ({ "x-api-key": key, "Content-Type": "application/json", "Cache-Control": "no-cache" });

const personSchema = z.object({ id: z.string(), first_name: z.string().nullable().optional(), last_name_obfuscated: z.string().nullable().optional(), title: z.string().nullable().optional() });
const peopleSchema = z.object({ people: z.array(personSchema).optional(), total_entries: z.number().optional() });

export interface ApolloPeople {
  profileCount: number;
  people: { firstName: string | null; lastNameObfuscated: string | null; title: string }[];
}

/** Everyone Apollo knows at the domain (first page of 100 is plenty for a 5–60 person startup). */
export async function searchPeople(key: string, domain: string): Promise<ApolloPeople> {
  const res = await politeFetch(`${BASE}/mixed_people/api_search`, {
    minIntervalMs: INTERVAL_MS,
    init: { method: "POST", headers: headers(key), body: JSON.stringify({ q_organization_domains_list: [domain], per_page: 100, page: 1 }) },
  });
  const body = peopleSchema.parse(await res.json());
  const people = (body.people ?? []).map((p) => ({ firstName: p.first_name ?? null, lastNameObfuscated: p.last_name_obfuscated ?? null, title: p.title ?? "" }));
  return { profileCount: body.total_entries ?? people.length, people };
}

const orgSchema = z.object({
  organization: z
    .object({
      id: z.string(),
      name: z.string().nullable().optional(),
      estimated_num_employees: z.number().nullable().optional(),
      linkedin_url: z.string().nullable().optional(),
      founded_year: z.number().nullable().optional(),
      industry: z.string().nullable().optional(),
    })
    .nullable()
    .optional(),
});

export interface ApolloOrg {
  id: string;
  headcount: number | null;
  linkedinUrl: string | null;
  foundedYear: number | null;
}

export async function enrichOrganization(key: string, domain: string, guard: CreditGuard): Promise<ApolloOrg | null> {
  guard.spend(`organization enrichment for ${domain}`);
  const body = orgSchema.parse(await fetchJson(`${BASE}/organizations/enrich?domain=${encodeURIComponent(domain)}`, { minIntervalMs: INTERVAL_MS, init: { headers: headers(key) } }));
  const o = body.organization;
  return o ? { id: o.id, headcount: o.estimated_num_employees ?? null, linkedinUrl: o.linkedin_url ?? null, foundedYear: o.founded_year ?? null } : null;
}

const jobsSchema = z.object({ organization_job_postings: z.array(z.object({ title: z.string().nullable().optional(), url: z.string().nullable().optional() })).optional() });

export async function jobPostings(key: string, orgId: string, guard: CreditGuard): Promise<{ title: string; url: string | null }[]> {
  guard.spend(`job postings for ${orgId}`);
  const body = jobsSchema.parse(await fetchJson(`${BASE}/organizations/${encodeURIComponent(orgId)}/job_postings`, { minIntervalMs: INTERVAL_MS, init: { headers: headers(key) } }));
  return (body.organization_job_postings ?? []).map((j) => ({ title: j.title ?? "", url: j.url ?? null }));
}

