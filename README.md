# Startup Hiring Radar

Finds startups that just raised money, can afford senior help, and have no finance or operations leader yet: the companies to approach before they post a CFO, COO or founding-team role. Built for Switzerland and Liechtenstein, with Germany and Austria as an option. Outreach always stays manual.

It suits job seekers looking for a senior startup role, fractional CFOs and COOs, recruiters, and service providers who sell to newly funded startups.

```
 funding.tech.eu API ─┐
 Kapitalradar (opt.) ─┼─► collect ─► resolve (Zefix, Impressum UID) ─► store ─► evaluate ─► Claude sector + wedge
 Sheet "Inbox" ───────┘                                                  │            (only companies still in play)
                                                                         ▼
                 website remote check ─► Claude web research ─► open-role check ─► X-ray second check ─► (Apollo, paid plans only)
                                                                         │
                                       Sheet: Focus · Pipeline · New this week · Watch · Inbox · Review · Closed
                                       (human columns read back first; no Sheet → CSV in .data/export/)
```

- **States**: `candidate` (passes every known filter, checks pending), `qualified`, `watch` (may change), `contacted` / `in_conversation` (set by you), `closed` with a reason. Re-derived each run, so a new round re-activates a company.
- **Countries**: each has a coverage mode (`regions.countries`): `any` (on-site fine), `remote` (remote-first companies only, checked on their website and careers pages) or `off`.
- **Information only, never filters**: engagement fit (`full_time`, `fractional`, `early`), comp hint, role angles (`finance`, `ops`, `ai_builder`).
- Spec: [docs/SPEC.md](docs/SPEC.md). Build decisions: [docs/decisions.md](docs/decisions.md). Working the list: [docs/PLAYBOOK.md](docs/PLAYBOOK.md).

## Quickstart (no accounts needed)

Needs Node 24.

```bash
npm ci
npm test
cp config/profile.example.json config/profile.json   # then edit it
npm run backfill -- --countries CH,LI --dry-run
```

Without `DATABASE_URL` it uses a local PGlite database in `.data/pglite`. Without Sheet credentials it writes the tabs as CSV to `.data/export/`. Without a Claude login it falls back to rule-based sector mapping. Every missing key is listed as `skipped:` at the end of the run, never silently.

**Your profile.** `config/radar.json` holds generic defaults. Your own settings go in `config/profile.json`, which is gitignored:
- country modes, local area and sector focus;
- warm-path investors and keywords;
- target compensation (information only);
- who reads the drafted opener.

Any key in the profile's `radar` section overrides the default.

## Full setup

Every step is optional; each one adds a source or a check. Put keys in `.env.local` (see `.env.example`).

1. **Database**: a Postgres database (for example a free Neon project) → `DATABASE_URL`. Needed for scheduled runs, since a CI runner's local database is thrown away.
2. **Google Sheet**: create an empty Sheet and a Google Cloud service account with the Sheets API enabled. Share the Sheet with the service account's email (Editor). JSON key (one line) → `GOOGLE_SERVICE_ACCOUNT_JSON`, Sheet id → `SHEET_ID`. The first real run creates the tabs.
3. **Claude** (sector classification, web research for the finance check): locally, once: `CLAUDE_CONFIG_DIR=.claude-classifier claude`, then `/login`. CI: `claude setup-token` → `CLAUDE_CODE_OAUTH_TOKEN`. Validate the finance check on companies you know: `npm run research-test -- <domain>:"<Name>"`.
4. **X-ray second check**: a Brave Search API key → `SEARCH_API_KEY` (the free tier is plenty).
5. **Kapitalradar** (optional, Switzerland only): unannounced rounds from the Swiss gazette. Needs read access to a Kapitalradar database → `KAPITALRADAR_DATABASE_URL`. Without it, rounds come from funding.tech.eu and the Inbox only.
6. **Apollo** (optional, paid plans only; the free plan blocks API people search): `APOLLO_API_KEY`, `npm run apollo-test -- <domains>`, then allow paid calls (see decision 34).
7. **Review the list** before switching on anything that costs money (spec §13, step 3).

## Scheduled runs (your private instance)

Run logs name companies and people. **Never run the schedule in a public repository**, where logs are public. Instead:

1. Create a private repository of your own.
2. Copy [`examples/instance-workflow.yml`](examples/instance-workflow.yml) to `.github/workflows/radar.yml` in it. It calls this repository's reusable workflow, so you get updates without copying code.
3. Add the secrets from the setup above, plus `RADAR_PROFILE` with the contents of your `config/profile.json`. Scheduled runs skip without `DATABASE_URL` and the profile.
4. Run the backfill once by hand (Actions → radar → Run workflow → `backfill`, dry run off).

It then runs daily (weekdays 10:00 UTC), weekly (Monday 06:30 Zurich) and monthly (1st).

## Working the Sheet

Start with the Focus tab and [docs/PLAYBOOK.md](docs/PLAYBOOK.md). Focus is the outreach funnel: open roles, in progress, priority A, priority B, then new companies to triage.

- **Outreach status**: `contacted`, `replied`, `call`, `in_conversation`, `not_interested`. Counts per month sit at the top of "New this week".
- **Do not contact**: `TRUE` deletes the company's contacts and blocks re-adding them.
- **Fix** (one cell, `;`-separated): `domain=acme.ch`, `uid=CHE-123.456.789`, `sector=fintech`, `country=DE`, `exclude`, `accept` (confirm a low-confidence match), `merge=<company_id of the record to keep>`.
- **Wedge**: drafted once; your edit wins from then on.
- **Inbox**: paste a name or domain plus a note ("intro via …"); the next run adds it as a manual company, never auto-closed.

Dry runs never read or write the Sheet: your edits wait for the next real run.

## Privacy and data

This tool stores business-role data about real people: names, titles, LinkedIn URLs and, with Apollo, business emails of founders and finance or ops leaders. You are responsible for how you use it.

- **Business-role fields only.** No full profiles, no private contact data. Cached lookups naming people are purged after 90 days.
- **Do not contact** removes a person's data and blocks re-adding it. Honour every such request.
- **Outreach stays manual.** The code never sends email or LinkedIn messages, never scrapes LinkedIn and never uses anyone's session. Keep it that way.
- **Your data stays yours.** The database, the Sheet and `.data/` exports hold the names; all are outside the repository (`.data/` is gitignored). Don't commit them, don't publish run logs, and don't publish the list.
- **Swiss and EU data protection** (nDSG, GDPR) apply to B2B outreach too: contact people about their business role, say where you found them if asked, and stop when asked.

**Contributing without leaking.** If you fork this and work on it with your own data nearby, the guard turns on with `npm install` (it sets `core.hooksPath` to `.githooks`: pre-commit, commit-msg and pre-push checks). Put the terms that must never be committed (your name, email, target companies, database ids) in `config/private-terms.txt` (gitignored), one per line. `npm run check:private` scans tracked files, every earlier commit and commit authors and messages (the hooks check each new commit and its identity); in CI it reads the same list from a `PRIVATE_TERMS` secret and prints only file and line, never the term.

## Costs and limits

funding.tech.eu: free, about 1 request/s (limit 120/min). Zefix and company websites: polite, cached 30–90 days. Claude: your subscription via `claude -p`, cached by input hash, capped at 400 classifications and 60 web-research checks (about 20 s each) per run. Open-role check: public job-board feeds and careers pages, at most 60 companies per run. Brave Search: at most 40 X-ray queries per run. Apollo: needs a paid plan for API people search; enrichment and job postings capped at 15 calls per run and 60 per month, off until paid calls are allowed.

## Data sources and credits

Funding data: [Tech.eu Funding Explorer](https://funding.tech.eu) (CC BY 4.0; every round keeps its deal URL as attribution). Company identity: [Zefix](https://www.zefix.ch). Swiss gazette signals: Kapitalradar (optional). Check each source's terms before you change how often you call it.

## License

[MIT](LICENSE)
