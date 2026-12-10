# Outcome Agent

An AI agent that runs my job and contract search with a human in the loop. It finds postings, scores fit against my profile with Claude, drafts outreach, and sends me a morning digest. I approve everything: it never sends email or submits applications on its own.

## Architecture

- **Worker** (`worker/`): TypeScript, runs once a day at 6 AM Central. Steps, in order:
  0. **Discover**: `worker/src/discovery/yc.ts` checks hiring YC startups (team size `YC_TEAM_SIZE`, default 11-500, from the public yc-oss mirror of YC's directory) for an Ashby, Greenhouse or Lever board and adds each one found as an enabled source with origin `yc`. A board counts only with proof: the company's own site links it (robots.txt respected), or its postings mention the company's website. A matching name alone is not enough. Up to `YC_DISCOVERY_MAX_PER_RUN` companies per run; misses are rechecked after 30 days; each check is recorded in `discovery_checks`. An existing source for the same board is left as it is.
  1. **Ingest**: pull postings from sources (Greenhouse, Ashby and Lever public job-board APIs, HN Who's Hiring, and the remote-only boards Remotive, Remote OK, Jobicy and Himalayas, each credited with "via …" and a link back per its terms; Himalayas is searched by role, not read in bulk), normalize, de-duplicate by content hash.
  2. **Rank locally (free)**: `worker/src/ranking/` scores every new posting against `profile_facts` with no API calls: local embeddings (bge-small via Transformers.js) match requirement lines to profile facts, BM25 adds keyword overlap, and rules read seniority, location and pay against the `preferences:` section of profile.yaml. Same output shape as Claude's. Stored in `scores` with model `local:…` and prompt version `ranker.vN`; bump `RANKER_VERSION` when ranking logic changes.
  3. **Score fit with Claude**: Claude scores the best-ranked postings (at most `SCORING_MAX_PER_RUN`, default 0 = off) against `profile_facts` with tool use. Output: overall score 0–100, sub-scores (skills, seniority, domain, location, pay), reasons that cite the posting line and the profile fact used.
  4. **Draft outreach**: for scores of 75 and up, find a contact and draft a short email; pick the best resume version.
  4b. **Follow-through** (`db/src/outreach.ts`): for each application I marked applied, drafts outreach to a contact named on the posting, then follow-ups 5 and 12 weekdays later (the second only if I sent the first). Drafts wait in the Outbox. Writing goes through a `DraftWriter`: `template.v1` now, Claude later.
  4a. **Inbox** (`db/src/inbox.ts`): see Inbox watcher below. Runs before 4b so a reply stops follow-ups the same morning.
  5. **Notify**: email one morning digest of new matches (score ≥ `MATCH_THRESHOLD`, default 60, posted within `MATCH_MAX_AGE_HOURS`, default 24, by the board's own publish date, and not in an earlier digest; at most `MATCH_DAILY_LIMIT`, default 20, best first, which also caps Today) through the Gmail API, to my own address only (`worker/src/gmail/`, setup in `docs/gmail-setup.md`). Each attempt is recorded in `digests`.
- **Review app** (`web/`): Next.js, listening on 127.0.0.1 only. Screens: Today, Match detail, Pipeline, Profile, Analytics, Sources and settings. Built so far: Today, and Match detail (`/match/[id]`) with the apply packet: an Apply button that opens the company's own application form (Ashby and Lever give a direct form link, stored as `postings.apply_url`), the recommended resume, your details and drafted answers to copy, and an "I submitted it" button that records the application and drafts outreach; plus the Outbox (`/outbox`), where drafts are edited and sent one click at a time (Open in Gmail until Gmail is connected), with reply drafts showing the email they answer; and the Pipeline (`/pipeline`), applications by stage with their last reply, where I can change a stage by hand. Drafts come from `db/src/apply.ts`, `db/src/outreach.ts` and `db/src/inbox.ts` (no Claude call).
- **Inbox watcher** (`db/src/inbox.ts`, step 4a of the worker, before follow-through): reads Gmail (read-only scope) for replies about applications I marked applied. Searches only for mail from people and domains I wrote to or that the posting names, or naming the company; reads headers first and opens an email only once it is tied to one application (thread, sender, domain, or company name from the company or its ATS). Sorts it through a `ReplyClassifier` (`rules.v1` now, Claude later): interview, question, rejection, acknowledgment, other. Interview moves the application to interviewing, rejection to rejected; any human reply discards waiting follow-ups and stops new ones. Interview and question replies get a reply draft in the Outbox (same Gmail thread, `In-Reply-To` set); a `[[…]]` placeholder must be filled in before Send works. Stores only matched emails, in `inbox_messages`, and events. The morning digest lists replies first.
- **Database**: Postgres, one schema shared by worker and web via `db/`.

## Stack

TypeScript (strict), Node 22, Next.js (App Router), Postgres 16, Drizzle ORM and migrations, Zod for all external data, Anthropic TypeScript SDK (`@anthropic-ai/sdk`), Vitest. Local dev with Docker Compose. pnpm.

## Data model

profile_facts, resume_versions, sources, postings, scores, outreach_drafts, applications, events, runs, digests, discovery_checks, settings, contacts, inbox_messages. `outreach_drafts` holds outreach, follow-ups and replies with status draft, sent or discarded. `applications.status` is opened, applied, interviewing or rejected. `settings.applicant` holds contact details for forms (from `applicant:` in profile.yaml); it is kept out of profile_facts so it never reaches ranking or Claude. `sources.origin` is `config` (sources.yaml) or `yc` (discovered). Every Claude call records model, input and output tokens and cost on its row or in `runs`.

## Rules (never break these)

- Never send an email without my click. Outreach and follow-ups are drafts in the review app's Outbox; one is sent (through my Gmail) only when I click Send on that draft. Nothing goes out on a schedule. The only automatic email is the morning digest to my own address.
- Never submit an application. The Apply button opens the company's own form; I fill it in and click Submit there. The app only records what I tell it.
- Contacts come from the company's team page or the hiring team or job poster named on the posting. Do not scrape LinkedIn: at most, generate a LinkedIn search link for me to open.
- Respect each source's terms and rate limits; use public APIs, not scraping, wherever one exists.
- Secrets live in `.env` only (`ANTHROPIC_API_KEY`, `DATABASE_URL`, Gmail OAuth). Never commit them; keep `.env.example` current.
- Validate every external payload (job APIs, Claude tool output) with Zod before it touches the database.
- Claude prompts live in `worker/prompts/` as versioned files, and each score stores the prompt version that produced it.

## Commands

Use Node 22 (`nvm use`, see `.nvmrc`).

- `docker compose up -d`: start Postgres (host port 5433)
- `pnpm db:migrate`: run migrations
- `pnpm db:generate`: generate a migration after changing `db/src/schema.ts`
- `pnpm db:seed`: load `profile.yaml` and `sources.yaml` into the database
- `pnpm worker:run`: run one full worker pass now (`--no-score` to ingest only, `--no-claude` to rank without Claude, `--no-digest` to skip the email, `--no-inbox` to skip reading Gmail for replies, `--no-discover` to skip YC discovery, `--limit N` to have Claude score up to N)
- `pnpm schedule:install` / `schedule:uninstall` / `schedule:status`: the macOS launchd job that runs `scripts/daily-run.sh` (starts Docker and Postgres, then `worker:run`) daily at 6:00 local time; logs in `logs/`
- `pnpm gmail:auth`: sign in to Gmail (send and read-only) for the digest, the Outbox and the inbox watcher; again every 7 days while the Google app is in Testing (see `docs/gmail-setup.md`)
- `pnpm dev`: run the review app at http://127.0.0.1:3000 (bound to localhost: server actions have no login)
- `pnpm test`: run tests (in-memory PGlite; no Docker or network needed)
- `pnpm typecheck`: typecheck every package
- `pnpm fixtures:record-claude`: replace the Claude test fixture with a real recorded response (one paid API call)

Keep this list accurate as scripts change.

## How to work in this repo

- Build one milestone at a time; finish it with tests before starting the next.
- Small commits with clear messages.
- Write tests for parsing, de-duplication and scoring output validation. Use recorded fixtures, not live APIs, in tests.
- When unsure about a product decision, ask me instead of guessing.

## Milestones

1. Profile store, one Greenhouse source, ingest + de-dupe, Claude fit scoring, results visible in a simple Today page. **Done**, plus free local ranking. Claude scoring is built and tested against a hand-written fixture; checking it against the live API (`pnpm fixtures:record-claude`, then a run with `SCORING_MAX_PER_RUN` above 0) is deferred until MVP, when Claude gets turned on.
2. All job sources, threshold, morning email digest.
3. Outreach drafts saved to Gmail, resume version selection, Match detail page.
4. Inbox watcher, Pipeline page, Analytics (reply rate by resume version).
5. Deploy (where it runs is still open: VPS with Docker Compose is the current plan).
