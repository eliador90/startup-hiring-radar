// Validate the web research check on companies whose answer is known, before it runs on the list.
//   npm run research-test -- acme.ch:"Acme" example.com:"Example"
import { researchCompany } from "../lib/pipeline/research";

const args = process.argv.slice(2);
if (!args.length) {
  console.error('usage: npm run research-test -- <domain>:"<name>" …');
  process.exit(2);
}
for (const a of args) {
  const [domain, name] = a.split(/:(.*)/s) as [string, string | undefined];
  const started = Date.now();
  try {
    const r = await researchCompany({ name: name ?? domain, website: domain, country: null, city: null, description: null });
    const p = (x: { found: boolean; name: string | null; title: string | null }) => (x.found ? `${x.name ?? "?"} (${x.title ?? "?"})` : "none found");
    console.log(`${name ?? domain} [${Math.round((Date.now() - started) / 1000)}s]: finance ${p(r.finance)} | ops ${p(r.ops)} | founder ${r.founder.name ?? "-"} | ${r.status} | ${r.notes}`);
  } catch (e) {
    console.log(`${name ?? domain}: ERROR ${(e as Error).message.slice(0, 200)}`);
  }
}
