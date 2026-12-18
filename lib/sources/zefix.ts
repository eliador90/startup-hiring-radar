// Zefix firm search (public REST, same endpoint Kapitalradar uses): name → candidate UIDs.
import { z } from "zod";
import { canonicalUid } from "../domain/basics";
import { cantonOf } from "../domain/places";
import { politeFetch } from "./http";

const SEARCH_URL = "https://www.zefix.ch/ZefixREST/api/v1/firm/search.json";

const firmSchema = z.object({
  name: z.string(),
  uid: z.string(),
  legalSeat: z.string().nullable().optional(),
  status: z.string().nullable().optional(),
  cantonalExcerptWeb: z.string().nullable().optional(),
});

export interface ZefixFirm {
  name: string;
  uid: string;
  legalSeat: string | null;
  canton: string | null;
  active: boolean;
}

/** "Carouge (GE)", "https://bs.chregister.ch/…", or the seat name itself. */
export function zefixCanton(legalSeat: string | null | undefined, excerptUrl: string | null | undefined): string | null {
  const inSeat = /\(([A-Z]{2})\)/.exec(legalSeat ?? "")?.[1];
  if (inSeat) return inSeat;
  const host = /^https?:\/\/([^/]+)/.exec(excerptUrl ?? "")?.[1] ?? "";
  const reg = /^([a-z]{2})\.chregister\.ch$/.exec(host)?.[1] ?? /\.([a-z]{2})\.ch$/.exec(host)?.[1];
  return reg ? reg.toUpperCase() : cantonOf(legalSeat);
}

export async function searchFirms(name: string, maxEntries = 10): Promise<ZefixFirm[]> {
  const res = await politeFetch(SEARCH_URL, {
    minIntervalMs: 500,
    passStatuses: [404],
    init: {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ name, languageKey: "en", maxEntries }),
    },
  });
  if (res.status === 404) {
    // Only Zefix's "no result" body means no match; any other 404 (moved endpoint) throws.
    const body = await res.text();
    if (body.includes("NORESULT")) return [];
    throw new Error(`Zefix search 404 without the no-result body: ${body.slice(0, 200)}`);
  }
  const raw = z.object({ list: z.array(z.unknown()).optional() }).parse(await res.json());
  return (raw.list ?? []).flatMap((f) => {
    const p = firmSchema.parse(f);
    const uid = canonicalUid(p.uid);
    if (!uid) return [];
    return [{ name: p.name, uid, legalSeat: p.legalSeat ?? null, canton: zefixCanton(p.legalSeat, p.cantonalExcerptWeb), active: p.status === "EXISTIEREND" }];
  });
}
