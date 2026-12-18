# Startup Hiring Radar playbook

How to turn the list into conversations. The Google Sheet is the interface; **Focus** (first tab) is where you work. The other tabs are reference.

## The funnel (Focus tab)

Focus lists only the companies that need an action from you, top to bottom:

| Tier | Who lands here | What to do |
|---|---|---|
| **1 · Open role** | The employer's own job board, careers page or ad shows a CFO, Head of Finance, Finance Lead, COO or similar role. The link is in "Ad link". | Highest odds: they already decided to hire. Apply through the ad **and** send the founder a short note (see below). |
| **1b · Role to confirm** | Web research reported a role, but no employer page confirms it. | Look for the ad before you write. If nothing confirms it within 30 days, the role closes by itself. |
| **2 · In progress** | Anything you marked `contacted`, `replied`, `call` or `in_conversation`. | Follow the "Next step" column: follow up after 7 days of silence, book the call, send a short proposal after the call. |
| **3 · Reach out: A** | Priority A, not contacted yet. | 5 to 10 per week. A short, specific intro (see the template below) built from "Why now" and the opener. |
| **4 · Reach out: B** | Priority B, not contacted yet. | After the A batch, or when an A is waiting on a reply. |
| **5 · Triage** | New in the last 14 days and no priority yet. | 10 minutes a week: set Priority A, B or C. To drop a company, write `exclude` in its Fix cell (Pipeline tab). |

Priority C, Watch and Closed never appear in Focus. They stay in their tabs, and a company comes back on its own when something changes, such as a new round, a remote signal or a lost finance leader.

**Editing:** change Priority, Outreach status and Notes directly in Focus or in Pipeline; the next run picks up whichever you changed. Fix and Do not contact live in the Pipeline tab only.

## Weekly rhythm (about 45 minutes, Monday)

1. **New this week tab (5 min).** The month's outreach counts sit at the top. Below: new rounds, newly found companies, open roles, finance hires.
2. **Focus tier 1 (15 min).** Act on every open role the same week. Roles get filled fast. Check 1b for ads you can find yourself.
3. **Focus tier 2 (5 min).** Follow-ups.
4. **Focus tier 5 (10 min).** Triage the newcomers into A/B/C.
5. **Focus tier 3 (10 min).** Send this week's A intros, then set `contacted`.
6. **Inbox tab (anytime).** Paste any startup you hear about, by domain if possible, with a note ("met at …", "intro via …"). It is in the list the next morning.

The pipeline runs by itself on weekdays (new Kapitalradar signals, research on new companies), on Mondays (funding.tech.eu sweep) and monthly (re-checks). You don't need to start anything.

## Statuses

`contacted` → `replied` → `call` → `in_conversation`. Use `not_interested` when they say no; the company closes and stays out of Focus. **Do not contact** = `TRUE` (Pipeline tab) when someone asks you not to write again; their contact data is deleted.

## Keeping drafts

Keep drafts in one place outside your mailbox, such as a notes database with one page per note and fields for Company, To, Subject, Language and Status (`Draft`, `Ready`, `Sent`). The drafts tool holds the wording; the Sheet holds who you contacted. When a note goes out, set its Status to `Sent` and the company's Outreach status to `contacted`.

## Writing the intro

About 130 to 160 words, in the job ad's language. Subject: `{Role} at {Company}`. Email first, a LinkedIn note on day 3, one follow-up on day 7, then stop. No CV attachment: it is already in the application, and the site link carries it.

> Hi {first name},
>
> I applied for the {role} role via {platform} and wanted to write to you directly.
>
> I came across {company} through {a source anyone can check: the funding announcement, an article, a LinkedIn post}, and {what they build} caught my attention because {one genuine personal link}.
>
> {Stage line: the kind of company and work where you do your best, e.g. building the first finance team after a Series A.}
>
> {Background, two or three sentences: your most relevant role with numbers ("legal entities", not "entities"), the second proof point, and something you built yourself. Drop details that only fit some companies.}
>
> I'm based in {city}{, open to remote and flexible on hours: remote roles only}. If you think there could be a fit, I'd be glad to talk.
>
> Best, {name} · {website}

**Voice**
- **Personal, not analyst.** Say how the company caught your attention and why it matters to you. Never explain their business back to them: "looks like a partner and unit-economics build" reads as AI-written.
- **The hook must be true.** It names a source the founder can check, and it links to a real interest or a real past role. Without one, drop the hook line.
- **Plain titles and words.** Write "CFO & COO", not a long title chain. Write "legal entities", not "entities". Use one short closing question, not a menu of options.

**Tailor the background to the company**
- **Lead with the most relevant role, not the most recent one.** Startups care most about startup leadership roles. A short or less relevant stint gets one clause: name, title, what kind of firm, no details.
- **Put the sector-specific proof where it matches.** Lead with industry experience only when the company is in that industry: for example lab operations for biotech, supply chain for hardware. Use fundraising experience for investor relations or fundraising roles.
- **Use a known name as shorthand.** A well-known customer or partner says more than an adjective.
- **Show numbers for what you built:** users, revenue, live and paid.

**Cut**
- **Hedges that make you look like a fallback:** "help you hire", "grow into the role", "own projects", and part-time offers on full-time ads.
- **"That's the work I've done"**, unless it is literally true.
- **Clauses that add length but no signal:** an extra location detail, a "including X" tail, flattery like "congrats on the round".

**One offer per note.** For a senior full-time ad you are a candidate for that role. Mention fractional only when the ad itself is fractional.

**Before sending**
- **Apply through the ad first.** The opening line says you did.
- **Check the ad is still live and the facts are right.** The round, the dates, and the order of your roles all match your CV.
- **Write a LinkedIn version under 300 characters** for day 3.
- **Never send automatically.** Every note goes out by hand.

## Where the facts come from

- **Rounds:** funding.tech.eu and the Swiss gazette via Kapitalradar.
- **Company identity:** Zefix and the website's legal notice.
- **Finance or ops leader, founder, status:** Claude web research, plus an X-ray LinkedIn search as a second check.
- **Open roles:** web research proposes them. Each run then checks the employer's job-board feed (Ashby, Greenhouse, Lever, Personio), careers page or ad. A careers link only counts if it still leads to the ad. A role off the company's own board closes, and comes back only if research reports it again.
- **Size and status:** Crunchbase, from the review you ran.

Every row links its evidence. Treat "no finance leader found" as likely, not certain. A quick look at LinkedIn before you write never hurts.

## Changing what the radar looks for

Edit `config/profile.json`, then update the GitHub secret:

```bash
gh secret set RADAR_PROFILE --repo <you>/<your-instance-repo> < config/profile.json
```

What you can change:
- **Countries:** `radar.regions.countries`, each `any`, `remote` or `off`.
- **Local area:** `radar.regions.localAreaCantons`.
- **Sectors that count only when remote or local:** `radar.filters.remoteOrLocalSectors`.
- **Warm-path investors:** `warmPaths.investors`.
- **Who reads the opener:** `pitch.about`.
