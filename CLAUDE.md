# Startup Hiring Radar

Pipeline: Swiss/Liechtenstein (optionally DACH) startups that recently raised and have no finance or ops leader yet, for manual outreach (fractional/full-time CFO, COO, AI builder). Spec: `docs/SPEC.md`. Departures from it: `docs/decisions.md`.

## Commands
- `npm test`, `npm run typecheck` (CI runs both; no network, PGlite in memory)
- `npm run daily|weekly|monthly|backfill -- [--dry-run] [--countries CH,LI] [--limit N]`
- `npm run export` writes the Sheet tabs as CSV to `.data/export/`
- `npm run apollo-test -- [--paid] <domain> …` (spec step 5)
- Schema change: edit `db/schema.ts`, then `npm run db:generate`; runs migrate on start.

## Rules
- Outreach stays manual. Never add code that sends email or LinkedIn messages, and never scrape LinkedIn or use anyone's LinkedIn session.
- Kapitalradar is read-only from here (its own project). Never import its code or write to its database.
- Thresholds live in `config/radar.json` (generic defaults), with personal overrides in `config/profile.json` (gitignored; CI: `RADAR_PROFILE` secret). Both are read only through `lib/config.ts`. Never put personal values (targets, warm paths, a person's bio) in committed files; tests use `config/profile.example.json`. Vocabulary lives in `lib/domain/vocab.ts`.
- `lib/domain/` is pure (no I/O). Every external response is zod-validated; failures throw with the URL, never return null silently.
- Apollo paid calls go through `CreditGuard` only. `no_coverage` must never read as "no CFO".
- This repository is public. Never commit personal details of the maintainer or anyone else: no names, emails, compensation, CV facts, outreach targets or statuses, Notion/Sheet/database identifiers, local paths. `npm run check:private` (also the pre-commit hook in `.githooks/` and a CI job) checks tracked files, every commit's files and commit metadata against a private term list kept outside the repo.
- Examples in docs, tests and comments are fictional (Acme, Nova, Jane Doe). Never cite companies, counts, dates or incidents from your own instance, and never port a commit from a private instance repository: copy the change as a patch.
- Person data: business-role fields only (name, title, LinkedIn URL, business email). `.data/` holds exports with names and is gitignored. Never commit person data, run logs or Sheet exports.
- Human Sheet columns (`Outreach status`, `Priority`, `Notes`, `Do not contact`, `Fix`, an edited `Wedge`) are read back first and never overwritten. Dry runs never read or write the Sheet.
