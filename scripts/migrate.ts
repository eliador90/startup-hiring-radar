// Apply db/migrations to Neon (DATABASE_URL) or the local PGlite database. Runs also migrate on start.
import { closeDb, migrateDb, usingLocalDb } from "../db/client";

await migrateDb();
console.log(`[migrate] done (${usingLocalDb() ? "local PGlite" : "Neon"})`);
await closeDb();
