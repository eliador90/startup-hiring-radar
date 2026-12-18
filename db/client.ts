// Neon (HTTP) in CI and when DATABASE_URL is set; otherwise a local PGlite database in
// .data/pglite, so the whole pipeline runs on a laptop with no accounts. Both speak the same
// pg-core schema. Neon HTTP has no interactive transactions, so nothing here uses them.
import { mkdirSync } from "node:fs";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import * as schema from "./schema";

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

let instance: Db | undefined;
let closer: (() => Promise<void>) | undefined;

export const usingLocalDb = () => !process.env.DATABASE_URL;

export async function db(): Promise<Db> {
  if (instance) return instance;
  const url = process.env.DATABASE_URL;
  if (url) {
    const { neon } = await import("@neondatabase/serverless");
    const { drizzle } = await import("drizzle-orm/neon-http");
    instance = drizzle(neon(url), { schema }) as unknown as Db;
  } else {
    const { PGlite } = await import("@electric-sql/pglite");
    const { drizzle } = await import("drizzle-orm/pglite");
    const dir = process.env.PGLITE_DIR ?? ".data/pglite";
    if (dir !== "memory://") mkdirSync(dir, { recursive: true });
    const client = new PGlite(dir);
    closer = () => client.close();
    instance = drizzle(client, { schema }) as unknown as Db;
  }
  return instance;
}

export async function migrateDb(): Promise<void> {
  const d = await db();
  const migrationsFolder = "db/migrations";
  if (process.env.DATABASE_URL) {
    const { migrate } = await import("drizzle-orm/neon-http/migrator");
    await migrate(d as never, { migrationsFolder });
  } else {
    const { migrate } = await import("drizzle-orm/pglite/migrator");
    await migrate(d as never, { migrationsFolder });
  }
}

export async function closeDb(): Promise<void> {
  await closer?.();
  instance = undefined;
  closer = undefined;
}
