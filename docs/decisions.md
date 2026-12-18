# Decisions taken during the build

Where the build departs from or fills a gap in `docs/SPEC.md`, and why.

1. **funding.tech.eu has a keyless JSON API** (`/api/v1/rounds`, `/companies/{id}`, CC BY 4.0, 120 req/min, 2000/day). Used instead of scraping the monthly pages; company pages give website, description and all rounds. Attribution: every round keeps its funding.tech.eu deal URL as evidence.
2. **International track on, ranked lower** ("also internationally, if a fit"). Default: Germany and Austria (DACH, German-speaking), through the same filters, with no local-area bonus. Superseded by per-country modes, see 21. Manual adds from any country are always kept.
3. **`candidate` = passes every known filter, checks pending.** The spec enriches only qualified companies but qualification needs headcount, which enrichment provides. So: a company with no failing filter whose unknowns enrichment or a people check can answer stays `candidate`; once checked and still unknown it goes to `watch`. The step-3 review list is the candidates.
4. **Unknown round amount → `watch`** (spec §3), even when Kapitalradar scores the increase as likely financing. Kapitalradar companies reach `qualified` only with a confirmation (startupticker amount) or a funding.tech.eu round. Runway still uses stage defaults (§7) and flags `amount_estimated`.
5. **Rounds seen by two sources merge**: a gazette increase and an announcement within 120 days are one round (announced date, largest known amount, most specific stage).
6. **Debt and grants are recorded, never "the last round".** A company with only debt or grants is out of scope.
7. **Claude classifies only companies still in play.** Ingest maps the source's sector tags instantly; Claude (cached by input hash) refines open companies and those closed only by the mapped sector. Keeps a 12-month backfill to minutes, not hours, of subscription use.
8. **Comp hint and engagement fit with unknown headcount** use only what is known (unknown team counts as matching for the tag, `unknown` for the comp hint). Both stay information only.
9. **`ai_builder` angle without job data**: AI sector and team < 20 is enough while job postings are unchecked (a pitch hint, never a filter).
10. **Score additions beyond the spec list**: `domain_edge` (+1 for sectors in `scoring.domainEdgeSectors`, the reader's own background), `verified_finance_gap` (+1 when the finance check is `none_found`/`partial`), `fresh_round` (+1 round ≤ 3 months). All weights in `config/radar.json`.
11. **Pipeline tab also holds `candidate`s and every manual add** (with a `State` column), Review holds low-confidence matches, Closed shows the reason. Added columns: `Region`, `State`, `Flags`, `Fix`.
12. **One `Fix` column instead of an overrides tab**: `domain=…; uid=…; sector=…; country=…; exclude; accept; merge=<company_id>`. The cell is the whole truth for that company's overrides (delete the text to remove one); merge is one-shot.
13. **Local PGlite when `DATABASE_URL` is unset**, so everything runs on a laptop without accounts. Neon in CI.
14. **Apollo spend gates**: paid calls need `APOLLO_PAID_CALLS=1`, never run in daily or backfill runs or dry runs, and stop at 15 per run / 60 per month. People API Search is documented as 0 credits; job postings are treated as paid until the step-5 test (`npm run apollo-test`) measures them.
15. **X-ray via Brave Search API** (open question §14): reads result titles only. A miss never turns `no_coverage` into `none_found`.
16. **Founder names**: funding.tech.eu founders when listed, Apollo first name + masked last name, LinkedIn URL from the founder X-ray. No profiles stored.
17. **Digest window**: signals created this week whose business date is within 45 days, so a backfill does not flood "New this week".
18. **Entity matching** (many Swiss companies came out low confidence at first): a single exact Zefix match is trusted and its registered seat wins over the source's city; one prefix match in the same canton ("Quanta" → "Quanta Labs AG") is accepted; no register entry at all plus a website means "keyed by domain" with a `no_uid` flag. Review now holds only real ambiguity.
19. **Stage filter uses the highest stage ever reached**: funding.tech.eu sometimes labels a late round "Series A" (for example a company that already had three Series C rounds).
20. **Privacy hardening** (security review): the classifier child process gets an allowlisted environment (no database, Apollo, search or Sheet secrets); the Claude CLI is pinned in CI; do-not-contact also purges cached lookups naming people, survives merges, and cached person data is purged after 90 days; CSV exports neutralise formulas; X-ray accepts only real `linkedin.com/in/` URLs.
21. **Per-country coverage modes** (location preferences differ per user). `regions.countries` has one entry per country with `mode`:
    - `any`: on-site is fine.
    - `remote`: the company needs a remote-first signal, from the classifier or from its website, careers or job-board pages. On homepages and about pages only team statements count ("remote-first", "fully/100% remote", "vollständig remote"). Careers pages may also use broader phrases ("Remote (EU)", "work remotely", "ortsunabhängig"). Product terms ("remote monitoring") never count. Without a signal the company closes as `not_remote_first` and is re-checked every 60 days. An unreachable site counts as "not checked", never as "no".
    - `off`: not collected; companies close as `country_not_covered`.
    - Unlisted countries count as `off`.
    - Example: see `config/profile.example.json`.
    - Nothing is deleted on a change; the next run re-derives every state. Kapitalradar (Swiss gazette) runs only when CH is not `off`. The local-area bonus is generic (`localAreaCantons`).
22. **Profile split**. `config/radar.json` holds generic defaults: CH/LI `any`, DE/AT present but `off`, no local area, no sector bonus. `config/profile.json` (gitignored; `config/profile.example.json` is the template) overrides any key, merging objects by key and replacing lists. It holds:
    - `radar`: country modes, local area, sector bonus;
    - `warmPaths`;
    - `targets` (information only);
    - `pitch`: the role and bio of whoever reads the drafted opener, filled into the classifier prompt.

    In CI the same JSON comes from the `RADAR_PROFILE` secret, and scheduled runs skip without it, so the shared database and Sheet never fall back to the defaults. Tests load the example profile, never a private one.
23. **Remote check v4**:
    - It follows sites that redirect to another domain. Their careers links were dropped before, so only homepages were read.
    - It reads the job-board feeds that careers pages embed (Personio, Ashby, Greenhouse, Lever).
    - A remote job counts only when it is open from Europe.
    - This found many remote-first companies the homepage-only check missed.
24. **Crunchbase facts** (optional) can come from a manual review through a Crunchbase connector. The scheduled runs have no Crunchbase API, so new companies get them only from a later review. The employee range is used only when it settles the 5–60 team rule (wholly inside or outside); a range straddling 60 waits for Apollo. Status `was_acquired` or `closed` closes the company.
25. **Close reasons in words** in the State column: the most specific flag, e.g. "no remote-first signal", "sector out of scope (other)", "excluded by you".
26. **Remote-or-local sectors** (a profile setting).
    - Two sectors, `consumer` and `food`, split out of `other` (classifier prompt v2).
    - `filters.remoteOrLocalSectors` (profile) puts a listed sector in scope only when the company is in the local area (`localAreaCantons`) or shows a remote-first signal.
    - Without either it closes as "needs a remote signal or local-area HQ".
    - The website remote check now also runs for such companies outside the local area.
27. **Finance check = web research + X-ray, not Apollo**.
    - Apollo's free plan has no API access to people search (`API_INACCESSIBLE`), and has 80 lead credits a month.
    - Instead, for Pipeline companies, headless Claude with read-only WebSearch/WebFetch looks for the finance leader, ops leader, founder and status (`prompts/research-v1.md`, `lib/pipeline/research.ts`).
    - It was validated on companies whose answer was known before it ran on the list (`npm run research-test`).
    - Cached per company and month, capped at 60 per run, re-checked after 30 days.
    - "None found" from research then gets one X-ray search (Brave) as a second check. A hit closes the company; a miss keeps "none found".
    - Apollo code stays for a paid plan later (founder emails, exact headcount).
28. **Deferred**: batching writes into `db.batch` (fine at a few hundred companies), a per-cadence `RunProfile` table, one shared field-merge rule for upsert and merge.
29. **Open roles need the employer's word.** Many "open roles" found by web research were not live on the employer's site: aggregators and search snippets keep closed ads for months.
    - Research now only proposes a role (`prompts/research-v3.md`). `lib/pipeline/roles.ts` checks each one on every run against job-board feeds, careers pages and the ad, and saves the ad link.
    - The verdict sits in the job_posting signal's `detail.roleCheck`, so no migration and nothing is deleted.
    - A board linked from the company's site or named after its full domain can close a role. A board guessed from a shorter name can only confirm one, since another firm may hold that name (`lever:nova` is not Nova's).
    - A careers link counts only while its page still names the role, or cannot be read, and only if it is https on the company's host or a hosted job board. A careers link can redirect to the general jobs page while a search snippet still shows the role. A page rendered only with JavaScript may show no heading, so such a role falls to "Role to confirm", the safer mistake.
    - Roles nothing confirms show as "1b · Role to confirm" and close after 30 days (`checks.unconfirmedRoleMaxDays`).
    - If most roles would close in one run (at least `checks.roleClosureAlarmMin`, more than `checks.roleClosureAlarmShare`), nothing closes and the run reports an error: that points at a changed feed or a matching bug.
30. **Kapitalradar lookback 21 days**. Kapitalradar publishes a release on the 1st and 15th, up to 17 days apart, instead of every weekday. With 14 days, entries published just after a snapshot could fall out of the window before the next release showed them, and the end of a long gap raised a false "no capital increases" anomaly. 21 covers the gap plus a weekend and a late cron. It does not cover a whole missed release: that gap is about a month, and the monthly run (35 days, 1st at 07:00 UTC) runs before that day's release.
31. **The Sheet is rewritten straight after its human columns are read** (spec §10 reads them first and writes at the end). A company can sit in Focus and Pipeline, and a copy showing the old value reads as a new edit. A dry run that took in an edit without rewriting the Sheet would let the next real run read the old copy and erase that edit.
    - Real runs now read and rewrite together (`takeHumanEdits`), so a later failure cannot leave the tabs disagreeing. Until the run's final write, the Sheet shows the last good data plus your edits.
    - Dry runs no longer touch the human columns or the Inbox, so their evaluation uses what the last real run stored.
    - Still open: a failure partway through the rewrite itself can leave one tab behind, and anything typed during a run is overwritten by that run's final write. Comparing against a snapshot of what was last written would close the first gap, but needs a schema change.
32. **No commercial-register finance check** (open question §14). The SOGC/SHAB notices on amtsblattportal.ch almost never name a finance role. Over 12 months, about 90 of 233,898 register notices for all of Switzerland mention one. Most of those are "Mitglied der Geschäftsleitung (CFO)" at established small and mid-sized firms, and some are company names such as "CFOtoGrow GmbH". Startups that are known to have a CFO mostly have none registered. Names and functions sit in free text only. The check would close almost nothing, so it was not built. The finance check stays Claude web research plus the X-ray second check (decisions 15 and 27).
33. **Accepted gaps**. These are known and left as they are on purpose:
    - A failure partway through the Sheet rewrite can leave one tab behind (decision 31). It needs a Google API failure mid-rewrite and costs at most one edit. The fix needs a schema change for a snapshot of what was last written.
    - A role whose ad renders only with JavaScript stays "1b · Role to confirm" (decision 29). It stays visible, which is the safer mistake.
    - A dead careers link does not close a role at once. The role closes after `checks.unconfirmedRoleMaxDays` (30), so a live role is never hidden.
    - Fixed in the public release (decision 36): a dry run cannot get a Sheet client at all (`sheetForRun`, tested in `lib/sheet/google.test.ts`), so it never takes in edits it would not write back.
34. **Apollo enrichment on hold** until a paid plan. The free plan blocks the People API Search, so founder emails and exact headcount are not fetched. The code stays. To turn it on: a paid Apollo plan, `APOLLO_API_KEY` set as a secret, and `APOLLO_PAID_CALLS=1`. The spend caps from decision 14 still apply, and the job-postings credit cost still needs `npm run apollo-test`.
35. **An X-ray hit must name this company in the headline**. The X-ray second check (decision 27) counted a LinkedIn result when the company name appeared anywhere in its title or snippet. Short or common names matched other firms and even first names.
    - `headlineNamesCompany` (`lib/sources/xray.ts`) now decides. The name must appear as whole words in the headline, not in the person's name or the snippet. Only a DACH legal form (AG, GmbH, SA, Sàrl, Sagl, SE, KG, UG) may follow it. Another capitalised word ("Nova Biopharma", "Nova CFO") or a cut-off ("Nova ...") rejects the hit.
    - Cached hits are held to the same rule, so a re-check in the same month does not bring an old match back.
    - Earlier closures are not reopened automatically: the code only changes future checks, and reopening is the user's call. Closures from web research are not affected.
    - Accepted misses: a headline that names the company only as "Acme CFO", a company shown with a non-DACH form ("Acme Inc."), or a profile whose headline leaves the company out. A miss keeps the research result, so the cost is an extra look, not a lost lead. A namesake inside a longer name ("Green Nova") still matches.
36. **Public repository, private runs** (MIT). Run logs name companies and people, so the schedule never runs in the public repository: `.github/workflows/pipeline.yml` is a reusable workflow (`workflow_call`, no cron), and each user runs it from a private repository of their own with `examples/instance-workflow.yml` and `secrets: inherit`. A called workflow checks out the caller's repository by default, so the code repository and ref are inputs. `APOLLO_PAID_CALLS` became an input too, since the caller's variables do not reach a called workflow. The dry-run guard moved into `sheetForRun` (decision 33).
