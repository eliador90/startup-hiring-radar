// X-ray fallback (spec §4/§8) through the Brave Search API: public search results for
// site:linkedin.com/in "<Company>" <titles>. Reads result titles and snippets only; never
// visits LinkedIn. A miss here proves nothing, so it never turns no_coverage into none_found.
import { z } from "zod";
import { isFounderTitle, isLeaderTitle } from "../domain/titles";
import type { CheckKind } from "../domain/vocab";
import { fetchJson } from "./http";

const URL_BASE = "https://api.search.brave.com/res/v1/web/search";

const resultSchema = z.object({ web: z.object({ results: z.array(z.object({ title: z.string(), url: z.string(), description: z.string().optional() })) }).optional() });

export interface XrayHit {
  name: string;
  title: string;
  url: string;
}

const QUERY_TITLES: Record<CheckKind | "founder", string> = {
  finance: '(CFO OR "Head of Finance" OR "VP Finance" OR "Finance Director" OR "Chief Financial Officer")',
  ops: '(COO OR "Head of Operations" OR "Chief Operating Officer" OR "VP Operations")',
  founder: '(Founder OR "Co-Founder" OR CEO)',
};

// The radar covers CH/LI/DE/AT companies, so only these legal forms may follow the name. Any
// other word after it ("Co., Ltd.", "Biopharma", "Bank") points to a different firm.
const DACH_FORM = String.raw`(?:gmbh\s*&\s*co\.?\s*kg|gmbh|ag|sa|s\.a\.|s[aà]rl|sagl|se|kg|ug(?:\s*\(haftungsbeschr[aä]nkt\))?)`;
const TRAILING_FORM = new RegExp(String.raw`[\s,]+${DACH_FORM}\s*$`, "iu");
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whether a LinkedIn headline names this company, not a namesake (decision 35). The name must
 * stand as whole words, optionally with a DACH legal form, and must not run on into another
 * capitalised word or a cut-off ("Nova Biopharma", "NOVA Bank", "Orion ..."). Separators and
 * lowercase words may follow ("CFO at Acme | ex-Google", "Acme since 2024").
 */
export function headlineNamesCompany(headline: string, company: string): boolean {
  const core = company.trim().replace(TRAILING_FORM, "").trim();
  if (!core) return false;
  const name = core.split(/\s+/).map(escapeRe).join(String.raw`\s+`);
  const re = new RegExp(String.raw`(?<![\p{L}\p{N}])${name}(?:[\s,]+${DACH_FORM})?(?![\p{L}\p{N}])`, "giu");
  for (const m of headline.matchAll(re)) {
    const rest = headline.slice(m.index + m[0].length).trimStart();
    if (rest === "" || !/^(?:\.\.|…|[\p{Lu}\p{N}])/u.test(rest)) return true;
  }
  return false;
}

/** "Jane Doe – CFO – Acme AG | LinkedIn" → name and headline, when the headline names the company. */
export function parseLinkedinResult(r: { title: string; description?: string }, company: string): { name: string; headline: string } | null {
  const parts = r.title.replace(/\s*\|\s*LinkedIn.*$/i, "").split(/\s+[-–—|]\s+/);
  const [name, ...rest] = parts;
  const headline = rest.join(" - ").trim();
  // Headline only: the person's own name ("Ivy …") or the snippet's job history is no proof.
  if (!name || !headline || !headlineNamesCompany(headline, company)) return null;
  return { name: name.trim(), headline };
}

/** Only real profile pages: https://(www.|ch.…)linkedin.com/in/… — never a lookalike path elsewhere. */
export function isLinkedinProfile(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && (u.hostname === "linkedin.com" || u.hostname.endsWith(".linkedin.com")) && u.pathname.startsWith("/in/");
  } catch {
    return false;
  }
}

export async function xray(key: string, company: string, kind: CheckKind | "founder"): Promise<XrayHit[]> {
  // Quotes stripped: a third-party company name must not break out of the site: restriction.
  const q = `site:linkedin.com/in "${company.replace(/["\\]/g, " ")}" ${QUERY_TITLES[kind]}`;
  const body = resultSchema.parse(await fetchJson(`${URL_BASE}?${new URLSearchParams({ q, count: "10" })}`, { minIntervalMs: 1100, init: { headers: { "X-Subscription-Token": key } } }));
  return (body.web?.results ?? []).flatMap((r) => {
    if (!isLinkedinProfile(r.url)) return [];
    const p = parseLinkedinResult(r, company);
    if (!p) return [];
    const ok = kind === "founder" ? isFounderTitle(p.headline) : isLeaderTitle(p.headline, kind);
    return ok ? [{ name: p.name, title: p.headline, url: r.url }] : [];
  });
}
