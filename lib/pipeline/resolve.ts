// Entity resolution (spec §9): a name and maybe a website → Zefix UID (CH), register number (LI)
// or domain (elsewhere), with a confidence. The Impressum UID is the strongest evidence; a single
// exact-stem active Zefix hit in the same canton is next; anything else is low confidence and goes
// to the Sheet's Review tab.
import { nameStem, normalizeDomain } from "../domain/basics";
import type { MatchConfidence } from "../domain/vocab";
import { readSite, type SiteFacts } from "../sources/website";
import { searchFirms, type ZefixFirm } from "../sources/zefix";
import { cached } from "./cache";

export interface Resolution {
  uid: string | null;
  liRegister: string | null;
  domain: string | null;
  canton: string | null;
  confidence: MatchConfidence;
  note: string;
}

export interface ResolveInput {
  name: string;
  country: string | null;
  website: string | null;
  canton: string | null;
}

/** The one cached website read and Zefix search (also used by the Inbox). */
export const cachedSite = (domain: string) => cached<SiteFacts>("site", domain, () => readSite(domain), 90);
export const cachedZefix = (stem: string) => cached<ZefixFirm[]>("zefix", stem, () => searchFirms(stem), 30);

/** Pure decision given the evidence (unit-tested). */
export function decide(input: ResolveInput, domain: string | null, siteFacts: SiteFacts | null, firms: ZefixFirm[]): Resolution {
  const stem = nameStem(input.name);
  const exact = firms.filter((f) => f.active && nameStem(f.name) === stem);
  const base = { domain, liRegister: null as string | null, canton: input.canton };

  if (input.country === "LI") {
    const reg = siteFacts?.liRegisters[0] ?? null;
    return { ...base, uid: null, liRegister: reg, confidence: reg || domain ? "high" : "low", note: reg ? "register number on website" : domain ? "keyed by domain" : "no website" };
  }
  if (input.country !== "CH") return { ...base, uid: null, confidence: domain ? "high" : "low", note: domain ? "keyed by domain" : "no website" };

  const siteUids = siteFacts?.uids ?? [];
  if (siteUids.length === 1) {
    const uid = siteUids[0]!;
    const firm = firms.find((f) => f.uid === uid);
    return { ...base, uid, canton: firm?.canton ?? input.canton, confidence: "high", note: firm ? "Impressum UID matches Zefix" : "UID from Impressum" };
  }
  if (siteUids.length > 1) {
    const both = exact.find((f) => siteUids.includes(f.uid));
    if (both) return { ...base, uid: both.uid, canton: both.canton ?? input.canton, confidence: "high", note: "Impressum UID matches Zefix name" };
  }
  // One active firm with exactly this name is the company; its registered seat beats the
  // source's city (funding databases often list the office, not the seat).
  if (exact.length === 1) {
    const f = exact[0]!;
    const moved = input.canton && f.canton && f.canton !== input.canton ? `, seat ${f.canton} (source said ${input.canton})` : "";
    return { ...base, uid: f.uid, canton: f.canton ?? input.canton, confidence: "high", note: `single exact Zefix match${moved}` };
  }
  if (exact.length > 1) {
    const inCanton = exact.filter((f) => f.canton === input.canton);
    const pick = inCanton.length === 1 ? inCanton[0]! : null;
    return { ...base, uid: pick?.uid ?? null, canton: pick?.canton ?? input.canton, confidence: "low", note: `${exact.length} exact Zefix matches${pick ? `, picked the one in ${pick.canton}` : ""}` };
  }
  // "Quanta" → "Quanta Labs AG": accept one prefix match in the source's canton.
  const prefix = firms.filter((f) => f.active && nameStem(f.name).startsWith(`${stem} `) && (!input.canton || f.canton === input.canton));
  if (prefix.length === 1) return { ...base, uid: prefix[0]!.uid, canton: prefix[0]!.canton ?? input.canton, confidence: "high", note: `Zefix prefix match: ${prefix[0]!.name}` };
  if (prefix.length > 1) return { ...base, uid: null, confidence: "low", note: `${prefix.length} Zefix prefix matches (${prefix.slice(0, 3).map((f) => f.name).join(", ")})` };
  // Nothing in the register to confuse it with: the website identifies the company.
  if (domain) return { ...base, uid: null, confidence: "high", note: "no Zefix entry found; keyed by domain (foreign entity or other legal name?)" };
  return { ...base, uid: null, confidence: "low", note: firms.length ? "no exact Zefix match and no website" : "not found in Zefix and no website" };
}

export async function resolve(input: ResolveInput): Promise<Resolution> {
  const domain = normalizeDomain(input.website);
  const siteFacts = domain && (input.country === "CH" || input.country === "LI") ? await cachedSite(domain) : null;
  const stem = nameStem(input.name);
  const firms = input.country === "CH" && stem.length >= 2 ? await cachedZefix(stem) : [];
  return decide(input, domain, siteFacts, firms);
}
