// Spec §13 step 5: Apollo test on known companies before the pipeline may spend credits.
// Prints coverage, the no_coverage rate and, with --paid, what enrichment and job postings cost.
//
//   npm run apollo-test -- acme.ch beta.io gamma.ch delta.ch epsilon.com          (free only)
//   npm run apollo-test -- --paid acme.ch beta.io …                                (needs APOLLO_PAID_CALLS=1)
import { config } from "../lib/config";
import { evaluateTitles } from "../lib/domain/titles";
import { CreditGuard, enrichOrganization, jobPostings, searchPeople } from "../lib/sources/apollo";

const args = process.argv.slice(2);
const paid = args.includes("--paid");
const domains = args.filter((a) => !a.startsWith("--"));
const key = process.env.APOLLO_API_KEY;
if (!key || !domains.length) {
  console.error("usage: APOLLO_API_KEY=… npm run apollo-test -- [--paid] <domain> [<domain> …]");
  process.exit(2);
}
const min = config().radar.checks.minProfilesForCoverage;
const guard = new CreditGuard(domains.length * 2, domains.length * 2, paid && process.env.APOLLO_PAID_CALLS === "1");
let noCoverage = 0;
for (const domain of domains) {
  const people = await searchPeople(key, domain);
  const titles = people.people.map((p) => p.title).filter(Boolean);
  const fin = evaluateTitles(titles, people.profileCount, "finance", min);
  const ops = evaluateTitles(titles, people.profileCount, "ops", min);
  if (fin.result === "no_coverage") noCoverage++;
  console.log(`\n${domain}: ${people.profileCount} profiles; finance ${fin.result} ${fin.matchingTitles.join(", ")}; ops ${ops.result} ${ops.matchingTitles.join(", ")}`);
  console.log(`  titles: ${titles.slice(0, 15).join(" · ")}`);
  if (!paid) continue;
  const org = await enrichOrganization(key, domain, guard);
  console.log(`  enrichment: ${org ? `headcount ${org.headcount}, org ${org.id}` : "no organization"}`);
  if (org) {
    const jobs = await jobPostings(key, org.id, guard);
    console.log(`  job postings: ${jobs.length} ${jobs.slice(0, 8).map((j) => j.title).join(" · ")}`);
  }
}
console.log(`\nno_coverage: ${noCoverage}/${domains.length}; paid calls made: ${guard.used}. Compare Apollo's credit balance before and after for the real cost.`);
