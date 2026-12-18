// Small pure helpers: dates, money, stages, names, domains, UIDs. No I/O.
import { createHash } from "node:crypto";
import type { Stage } from "./vocab";

// ---- dates (ISO yyyy-mm-dd strings throughout) ----------------------------------------------

export const zurichDate = (d: Date): string => d.toLocaleDateString("sv-SE", { timeZone: "Europe/Zurich" });

export function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function addMonths(iso: string, months: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString().slice(0, 10);
}

/** Fractional months from `from` to `to` (30.44-day months); negative if `to` is earlier. */
export const monthsBetween = (from: string, to: string): number =>
  (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / (30.44 * 86_400_000);

// ---- money ----------------------------------------------------------------------------------

/** Amount in CHF at the configured approximate rate; null when the currency has no rate. */
export function toChf(amount: number | null, currency: string | null, fxChfPer: Record<string, number>): number | null {
  if (amount === null || !currency) return null;
  const rate = fxChfPer[currency.toUpperCase()];
  return rate === undefined ? null : Math.round(amount * rate);
}

export const formatChfM = (chf: number | null): string => (chf === null ? "" : `${(chf / 1e6).toFixed(chf < 10e6 ? 1 : 0)}M`);

// ---- stages ---------------------------------------------------------------------------------

/** Free-text round labels ("Series A", "pre-seed", "Debt", "Seed extension") to the stage enum. */
export function parseStage(label: string | null | undefined): Stage {
  const s = (label ?? "").toLowerCase();
  if (!s.trim()) return "unknown";
  if (/pre[-\s]?seed/.test(s)) return "pre_seed";
  if (/\bseed\b/.test(s)) return "seed";
  if (/series\s*a\b/.test(s)) return "series_a";
  if (/series\s*b\b/.test(s)) return "series_b";
  if (/series\s*[c-z]\b/.test(s)) return "series_c_plus";
  if (/growth|late|ipo|pre[-\s]?ipo/.test(s)) return "growth";
  if (/debt|loan|credit|venture debt/.test(s)) return "debt";
  if (/grant|award|prize|innosuisse|venture kick/.test(s)) return "grant";
  return "other";
}

const STAGE_RANK: Record<Stage, number> = { unknown: -1, other: -1, grant: -1, debt: -1, pre_seed: 0, seed: 1, series_a: 2, series_b: 3, series_c_plus: 4, growth: 5 };
export const stageRank = (s: Stage) => STAGE_RANK[s];
/** The most advanced stage in a non-empty list. */
export const topStage = (stages: readonly Stage[]): Stage => stages.reduce((a, b) => (stageRank(b) > stageRank(a) ? b : a));

/** "2026-11-01" → "2026-11" (monthly cache keys and cut-offs). */
export const monthKey = (iso: string) => iso.slice(0, 7);

// ---- names, domains, UIDs -------------------------------------------------------------------

const LEGAL_FORMS = /\b(?:ag|sa|s\.a\.|gmbh|sarl|sàrl|sagl|ltd|inc|llc|plc|se|bv|ug|kg|co|holding|in liquidation|haftungsbeschrankt)\b/g;

/** Lower case, umlauts transliterated, accents stripped, punctuation to spaces. */
export function normalizeName(s: string): string {
  return s
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** The distinctive part of a name: "Orion Bio AG" → "orion bio". */
export const nameStem = (name: string): string => normalizeName(name).replace(LEGAL_FORMS, " ").replace(/\./g, " ").replace(/\s+/g, " ").trim();

/** "https://www.Orion.example/en" → "orion.example"; null for anything that is not a host. */
export function normalizeDomain(input: string | null | undefined): string | null {
  const raw = (input ?? "").trim();
  if (!raw) return null;
  try {
    const host = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.toLowerCase().replace(/^www\./, "");
    return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) ? host : null;
  } catch {
    return null;
  }
}

export const looksLikeDomain = (s: string) => /^(https?:\/\/)?(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/i.test(s.trim());

/** Canonical Swiss UID "CHE123456789" from any spelling (CHE-123.456.789, CHE 123 456 789). */
export function canonicalUid(s: string | null | undefined): string | null {
  const m = /CHE[\s\-‐–]*(\d{3})[\s.]*(\d{3})[\s.]*(\d{3})/i.exec(s ?? "");
  return m ? `CHE${m[1]}${m[2]}${m[3]}` : null;
}

/** Every distinct Swiss UID on a page (Impressum text). */
export const uidsInText = (text: string): string[] =>
  [...new Set([...text.matchAll(/CHE[\s\-‐–]*\d{3}[\s.]*\d{3}[\s.]*\d{3}/gi)].map((m) => canonicalUid(m[0])!))];

/** Liechtenstein register numbers (FL-0002.123.456-7) on a page. */
export const liRegistersInText = (text: string): string[] => [...new Set([...text.matchAll(/FL[\s-]*\d{4}\.\d{3}\.\d{3}-\d/g)].map((m) => m[0].replace(/\s/g, "")))];

export const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");
