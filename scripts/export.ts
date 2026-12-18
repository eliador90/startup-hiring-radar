// Write every Sheet tab as CSV to .data/export/ (gitignored) without running the pipeline.
//   npm run export
import { closeDb, migrateDb } from "../db/client";
import { zurichDate } from "../lib/domain/basics";
import { exportCsv } from "../lib/sheet/sync";

await migrateDb();
for (const f of await exportCsv(zurichDate(new Date()))) console.log(f);
await closeDb();
