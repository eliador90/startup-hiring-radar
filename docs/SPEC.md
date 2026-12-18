# Startup Hiring Radar: Build Spec (v2)

An always-on database of Swiss and Liechtenstein startups that recently raised, can afford senior help, and have no finance or ops leader yet. It grows from automated sources and from companies you add by hand. A weekly digest shows what is new or changed. Outreach stays manual.

v1 27 Oct 2026, v2 1 Nov 2026.

What changed from v1:
- Database first, with a company lifecycle, instead of a weekly list.
- Manual company adds through a Sheet inbox.
- Re-checks of known companies and change detection (new round, finance hire, job posts).
- Role angles beyond finance: ops, AI builder, co-founder level.
- Engagement-fit tag (fractional, full-time, early) and a comp hint, both information only. Neither filters or ranks.
- Entity resolution and "no data" vs "none found" made explicit.
- Privacy and source-terms section.

---

## 1. Goal

Find funded startups that are likely to need a senior finance or operations lead soon, before they post the role:
- Full-time CFO, Head of Finance, COO, early AI builder, or co-founder-level role.
- Fractional CFO work as the entry point where a full-time hire is too early.

The spec was written for one job seeker; the same list serves fractional CFOs, recruiters and service providers who sell to newly funded startups.

Fractional, full-time and co-founder-level roles are all in scope. Compensation is discussed in conversation once a founder is interested. The pipeline shows a comp hint per company (§3) but never uses it to filter, exclude or rank.

Target compensation, if you set one, lives in the gitignored profile (`targets` in `config/profile.json`) and is information only.

Proposed success metric (tune after month 1): contacted, replied and call counts per month, tracked in the Sheet.

Non-goals for v1:
- No automated outreach (no emails, no LinkedIn messages).
- No LinkedIn scraping and no use of the user's LinkedIn session by the pipeline.
- No VC-firm track (later).

---

## 2. Data model

Postgres (Neon) is the system of record. The Google Sheet is the working view (see §10).

| Table | Content |
|---|---|
| `companies` | One per company. Key: Zefix UID (CH) or register number / domain (LI). Name, domain, canton, sector, founded, headcount, sources, lifecycle state, role angles, scores, first_seen, last_checked |
| `rounds` | Many per company: date, amount, currency, stage, source, confidence |
| `signals` | Dated, with evidence link: capital_increase, round_announced, finance_leader_found, ops_leader_found, job_posting (finance / ops / engineering), headcount_change |
| `people_checks` | Per check: date, source, result, matching titles. No full profiles stored |
| `contacts` | Minimal: founder or role holder name, title, LinkedIn URL, business email if revealed |
| `outreach` | Human-owned fields read back from the Sheet: status, dates, notes, priority, do_not_contact |
| `overrides` | Manual corrections: domain, sector, merge two records, exclude |
| `runs` | Run log: counts, Apollo credits spent, errors |

Lifecycle states:
- `candidate`: found, checks not done yet.
- `qualified`: passes all hard filters.
- `watch`: fails a condition that may change (team too small, amount or headcount unknown, round 12 to 24 months old with runway left).
- `contacted`, `in_conversation`: set by you in the Sheet.
- `closed`, with reason: finance_leader_hired, runway_low, out_of_scope, not_interested, do_not_contact.

Transitions are automatic except the human ones. A new round re-activates a `watch` or `closed (runway_low)` company. A newly found finance leader closes a company unless you have it in conversation.

---

## 3. Filter

Hard filters for `qualified`:

| Field | Rule |
|---|---|
| HQ | Switzerland or Liechtenstein |
| Stage | Pre-seed to Series A. Series B only if total raised < CHF 30M |
| Last round | Within the last 12 months |
| Round size | ≥ CHF 1M (unknown amount goes to `watch` with a flag) |
| Runway | Estimated remaining runway ≥ 12 months (see §7) |
| Sector | Web3/crypto, fintech, AI, deep tech, SaaS, robotics, biotech, longevity, healthtech, medtech |
| Excluded | Traditional banking, insurance |
| Team | 5 to 60 people |
| Finance leader | None found (see §8) |

Engagement-fit tag (a hint for the opening pitch, information only):

| Tag | Rule (defaults, tunable) | Opening pitch |
|---|---|---|
| `full-time` | Total raised ≥ CHF 5M or Series A+, and team ≥ 15 | Full-time CFO/COO, fractional as a start |
| `fractional` | ≥ CHF 1M raised, team 5 to 30 | Fractional first, full-time later |
| `early` | Pre-seed/seed, team < 10 | Fractional, co-founder or early builder |

A company can carry more than one tag. The tag never excludes a company and never lowers its score.

Comp hint (information only, about a full-time role at the target compensation):

| Hint | Rule (defaults, tunable) | Meaning |
|---|---|---|
| `likely_ok` | Total raised ≥ CHF 5M or Series A+, and team ≥ 15 | Target comp is realistic for a full-time hire |
| `stretch` | Total raised CHF 2M to 5M, or team 5 to 15 | Possible but tight; fractional is the natural start |
| `unlikely_full_time` | Total raised < CHF 2M | Fractional or equity-heavy role more realistic |
| `unknown` | Amount or headcount missing | No hint |

Rationale: a senior full-time hire costs a startup roughly CHF 180K to 220K a year with Swiss employer contributions. The CHF 2M and 5M cut-offs are assumptions to check against the first real list. The hint says nothing about fractional work, which fits all three.

Role angles (a company can have several):
- `finance`: no finance leader found.
- `ops`: no COO or Head of Operations found.
- `ai_builder`: AI sector, team < 20, engineering roles posted or founding-engineer signals.

Scoring signals (rank, never exclude):
- Treasury complexity (crypto + fiat, token, multi-entity).
- Remote-first or international team.
- Local-area HQ (`regions.localAreaCantons`).
- Finance, ops or founding roles posted.
- Warm path: investors or keywords you list in the profile (`warmPaths`).

---

## 4. Sources

| Layer | Source | Use | Cost |
|---|---|---|---|
| Unannounced rounds | Kapitalradar DB (read-only role, current release) | Capital increases scored as likely financing, capital history, startupticker confirmations | Free |
| Announced rounds | startupticker.ch (via Kapitalradar) | Confirmed rounds, amount, stage | Free |
| Backfill + gap | funding.tech.eu Swiss monthly pages | Rounds with no gazette match (about 1/3), Liechtenstein | Free |
| Company age | Zefix / SHAB | Incorporation date | Free |
| Finance/ops check | Apollo People API Search | Titles at company domain | Free (verify on first call) |
| Second signal | Web search API, X-ray query (`site:linkedin.com/in "<Company>" CFO`) | Catch thin Apollo coverage | Low |
| Job postings | Apollo organization job postings, careers page | Finance, ops, founding roles posted | Verify cost |
| Headcount | Apollo Organization Enrichment | `qualified` and manual companies only | 1 to 8 credits per company |
| Manual | Sheet "Inbox" tab | Companies you find yourself | Free |

Kapitalradar stays untouched. This repo only reads its database. Kapitalradar is public, eval-gated and privacy-first; this pipeline handles person data for outreach and must stay separate.

Kapitalradar's precision on "likely financing" is still uncertain (wide intervals in its eval). Its candidates enter as `candidate` with the tier shown, never straight to `qualified`.

Liechtenstein is not in SHAB. It comes only from funding.tech.eu and startupticker.

---

## 5. Manual adds

- Sheet tab "Inbox": you paste a company name or domain, plus an optional note ("met at X", "intro via Y").
- The next daily run resolves it (§9), runs every check and enrichment, and adds it with `source = manual`.
- Manual companies are never auto-closed by hard filters. Failed filters show as flags, so you can still pursue them.
- Processed rows move from Inbox to the main tab with a link back.

---

## 6. Pipeline and schedule

```
collect → resolve → classify → filter → check → enrich → score → sync
```

| Cadence | Work |
|---|---|
| Daily, weekdays, after Kapitalradar's 09:15 UTC run | New Kapitalradar events and confirmations become candidates. Process the Inbox. Free checks on new candidates |
| Weekly, Monday 06:30 Europe/Zurich | funding.tech.eu sweep. Enrichment for newly qualified companies (credit cap). Build the "New this week" digest |
| Monthly | Re-check active companies (qualified, watch, contacted): finance/ops leader, job postings, new rounds. Free checks first; enrichment only when something changed |

Each step is idempotent and cached by input hash, so a re-run costs nothing extra (same pattern as Kapitalradar).

Change detection: every run diffs against the last known state and writes `signals`. The digest is built from signals, not from a full re-list.

---

## 7. Runway estimate

```
runway_months = amount_raised / (headcount × monthly_cost_per_fte)
remaining     = runway_months − months_since_round
```

- `monthly_cost_per_fte` default CHF 15,000 (fully loaded, Swiss). Configurable.
- Amount unknown: stage defaults (pre-seed CHF 1.5M, seed CHF 4M, Series A CHF 12M), flag `amount_estimated`.
- Headcount unknown: skip the runway filter, flag `runway_unknown`, state `watch`.
- Multiple rounds: use the latest round plus 50% of the previous one if it was within 24 months (tunable).

A rough proxy, not a forecast. It exists to drop companies that are clearly near the end of their money.

---

## 8. Finance and ops leader check

Finance leader titles (case-insensitive, at the company's domain):
`CFO, Chief Financial Officer, VP Finance, Head of Finance, Finance Director, Director of Finance, Finanzchef, Leiter Finanzen, Head of Finance & Operations, Directeur financier, Responsable financier`

Ops leader titles:
`COO, Chief Operating Officer, Head of Operations, VP Operations, Leiter Operations, Directeur des opérations`

Recorded but not excluding: `Controller, Finance Manager, Accountant, Office Manager`.

Results per check:
- `none_found`: the source knows enough people at the company (default ≥ 3 profiles) and none match.
- `no_coverage`: the source returns fewer than 3 people. Unknown, not "none". Falls back to X-ray search; if still unknown, state stays `watch` with a flag.
- `finance_leader_found` / `ops_leader_found`, with title and source link.
- `partial`: finance staff but no leader.

Small Swiss startups are often thin in Apollo, so `no_coverage` must never read as "no CFO".

---

## 9. Entity resolution

The hardest part of the pipeline. Each source names companies differently.

- Kapitalradar already gives a Zefix UID.
- startupticker and funding.tech.eu give a name and sometimes a website: match through Zefix search after stripping legal forms (AG, SA, GmbH, Sàrl) and normalising umlauts.
- Confirm the domain through the website's Impressum, which in Switzerland usually shows the UID (CHE-xxx.xxx.xxx).
- Every match gets a confidence. Low-confidence matches go to a "Review" tab in the Sheet instead of the main list.
- `overrides` table for manual fixes (wrong domain, merge duplicates). Overrides always win over automated matches.

---

## 10. Google Sheet (working view)

Tabs:
- **Pipeline**: `qualified`, `contacted`, `in_conversation`, sorted by score.
- **New this week**: digest of new companies and changes (new round, finance hire, job post).
- **Watch**: companies that may qualify later.
- **Inbox**: manual adds.
- **Review**: low-confidence entity matches.
- **Closed**: with reason.

Columns (Pipeline):
`Company | Domain | Canton | Sector | Stage | Last round date | Amount (CHF) | Amount source | Total raised | Headcount | Founded | Runway est. (months left) | Engagement fit | Comp hint | Role angles | Finance check | Ops check | Score | Wedge (one line) | Founder name | Founder LinkedIn URL | Evidence links | First seen | Last change | Outreach status | Priority | Notes | Do not contact | company_id (hidden)`

Column ownership:
- Machine columns are rewritten every run.
- Human columns (`Outreach status`, `Priority`, `Notes`, `Do not contact`) are read back into the database at the start of every run and never overwritten.
- Sync key: hidden `company_id`. Each run reads human columns first, then writes machine columns.
- `Wedge` is auto-drafted once and then treated as human-owned if you edit it.

---

## 11. Privacy and source terms

- Personal settings (target compensation, warm paths, the opener's reader) stay in the gitignored profile. Person data stays in your own database, Sheet and `.data/` exports, never in the repo.
- Store only business-role data: name, title, LinkedIn URL and business email for founders and finance/ops role holders. No full profiles, no personal contact data.
- Swiss data protection (nDSG): B2B outreach on business data; `do_not_contact` deletes the contact rows and blocks re-adding.
- Check funding.tech.eu and startupticker.ch terms before scraping; rate-limit and cache. No LinkedIn scraping.

---

## 12. Stack and ops

- TypeScript, Node 24, Drizzle, Neon Postgres (own database, separate from Kapitalradar).
- Claude via `claude -p` headless with `CLAUDE_CODE_OAUTH_TOKEN`, cached by input hash (reuse Kapitalradar's classifier backend pattern).
- GitHub Actions: daily, weekly and monthly workflows, plus manual trigger for backfill.
- Secrets: `KAPITALRADAR_DATABASE_URL` (read-only role), `DATABASE_URL`, `APOLLO_API_KEY`, `SEARCH_API_KEY`, `GOOGLE_SERVICE_ACCOUNT_JSON`, `CLAUDE_CODE_OAUTH_TOKEN`.
- Credit guard: hard cap on Apollo enrichment calls per run (default 15) and per month (default 60). A run stops loudly instead of overspending.
- Failed run emails the repo owner; the Sheet keeps its last good state.

---

## 13. Build order

1. Repo scaffold, Neon schema, read-only connection to Kapitalradar's current release.
2. `collect` from Kapitalradar plus a 12-month funding.tech.eu backfill. Entity resolution with the Review tab.
3. `classify` sector, apply the free filters, assign lifecycle states. Sync machine columns to the Sheet.
   **Stop here and review the list before spending any Apollo credits.**
4. Inbox processing for manual adds.
5. Apollo test on 5 known companies: coverage, `no_coverage` rate, real credit cost.
6. Checks, job postings, enrichment, runway, engagement fit, role angles, scoring.
7. Human-column read-back, change detection, "New this week" digest.
8. Daily, weekly and monthly schedules.

---

## 14. Open questions

- Which web search API for X-ray queries (cost and terms).
- ~~Parse signatory roles (e.g. a registered CFO) from raw SHAB XML in this repo, or rely on Apollo plus X-ray?~~ Resolved: the register almost never names a finance role, so web research plus X-ray stays (decision 32).
- Apollo job postings: credit cost per call. On hold with all Apollo enrichment until a paid plan (decision 34).
- Engagement-fit thresholds (CHF 5M, team 15): revisit after the first real list.
