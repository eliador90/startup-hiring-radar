// Input-hash cache for external calls and classifications (spec §6). `maxAgeDays` lets source
// lookups refresh (company pages, websites) while paid or model results are kept forever.
import { and, eq, gte, inArray, like, lt, or } from "drizzle-orm";
import { db } from "../../db/client";
import { cache } from "../../db/schema";

export async function getCached(namespace: string, key: string, maxAgeDays?: number): Promise<unknown | null> {
  const d = await db();
  const conds = [eq(cache.namespace, namespace), eq(cache.key, key)];
  if (maxAgeDays !== undefined) conds.push(gte(cache.createdAt, new Date(Date.now() - maxAgeDays * 86_400_000)));
  const [row] = await d.select({ value: cache.value }).from(cache).where(and(...conds));
  return row?.value ?? null;
}

export async function putCached(namespace: string, key: string, value: unknown): Promise<void> {
  const d = await db();
  await d
    .insert(cache)
    .values({ namespace, key, value: value as object })
    .onConflictDoUpdate({ target: [cache.namespace, cache.key], set: { value: value as object, createdAt: new Date() } });
}

/** Namespaces that hold person data (names, titles, LinkedIn URLs): purged by age and on do-not-contact. */
export const PERSON_DATA_NAMESPACES = ["xray", "apollo_people", "fte_company"] as const;

/** Retention: drop entries older than `days` (spec §11: no person data kept longer than needed). */
export async function purgeOlderThan(namespaces: readonly string[], days: number): Promise<number> {
  const d = await db();
  const res = await d
    .delete(cache)
    .where(and(inArray(cache.namespace, [...namespaces]), lt(cache.createdAt, new Date(Date.now() - days * 86_400_000))))
    .returning({ key: cache.key });
  return res.length;
}

/** Do-not-contact: drop every cached lookup about one company (keys start with its domain or name, or are its source id). */
export async function purgeCompany(c: { domain: string | null; name: string; fteId: string | null }): Promise<void> {
  const d = await db();
  const conds = [and(eq(cache.namespace, "xray"), like(cache.key, `%:${c.name}:%`))];
  if (c.domain) conds.push(and(eq(cache.namespace, "apollo_people"), like(cache.key, `${c.domain}:%`)));
  if (c.fteId) conds.push(and(eq(cache.namespace, "fte_company"), eq(cache.key, c.fteId)));
  await d.delete(cache).where(or(...conds));
}

// Values are wrapped as { v }, so a cached null (e.g. "Apollo has no such organization") is a
// hit and never paid for twice. Only these three functions know the wrapper.

/** The cached value, or undefined on a miss (or a stale entry). */
export async function peekCached<T>(namespace: string, key: string, maxAgeDays?: number): Promise<T | undefined> {
  const hit = (await getCached(namespace, key, maxAgeDays)) as { v: T } | null;
  return hit === null ? undefined : hit.v;
}

export const storeCached = <T>(namespace: string, key: string, value: T) => putCached(namespace, key, { v: value });

/** Read through the cache; `fetcher` runs only on a miss (or a stale entry). */
export async function cached<T>(namespace: string, key: string, fetcher: () => Promise<T>, maxAgeDays?: number): Promise<T> {
  const hit = await peekCached<T>(namespace, key, maxAgeDays);
  if (hit !== undefined) return hit;
  const value = await fetcher();
  await storeCached(namespace, key, value);
  return value;
}
