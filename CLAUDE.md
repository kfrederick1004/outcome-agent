# Outcome Agent

An AI agent that runs a job and contract search with a human in the loop. It finds postings, scores fit against the user's profile, drafts outreach, and sends a morning digest. The user approves everything: it never sends email or submits applications on its own.

It runs in two ways:

- **Self-hosted** (worker + private review app + Postgres): the daily pipeline for one person's real search.
- **Public demo** (https://outcomeagent.app, `OUTCOME_MODE=demo`): sample profiles and jobs, or a pasted resume and job, with no login, no database and no real sends.

## Architecture

- **Core** (`core/`, `@outcome/core`): portable code with no database and no Node-only APIs (except `core/src/server.ts`). The demo, the worker and tests all use it.
  - `profile.ts`: `ProfileSchema` (Zod), the typed profile, and `toProfileFile()`, which converts it to the worker's `profile.yaml` format. The profile is data, never code.
  - `samples/`: three fictional sample profiles (full-stack engineer, product designer, freelance data contractor) and 15 fictional sample postings.
  - `jobs/`: the `JobSource` interface with `SampleJobsSource` and `PastedJobSource`. A pasted link is read through the Greenhouse, Lever or Ashby public API when it is one, otherwise as a plain page (5 s, 1 MB, SSRF-guarded by `guardedFetch` in `server.ts`). LinkedIn links are refused, and the visitor is asked to paste the text.
  - `match/`: the `Matcher` interface (score 0–100, verdict strong/partial/none, the requirements met with the experience that meets them, and what's missing). `ClaudeMatcher` uses the cheap model; `KeywordMatcher` is free and deterministic.
  - `draft/`: the `Drafter` interface (outreach email plus tailored resume bullets). `ClaudeDrafter` uses the stronger model; `TemplateDrafter` is free.
  - `resume.ts`: plain-text resume to profile, with Claude (validated against `ProfileSchema`) or a free heuristic.
  - `digest.ts` and `notify.ts`: the one digest renderer and the `Notifier` interface. The worker's Gmail notifier and the demo's `DigestPreview` render the same email; `DigestPreview` never sends.
  - `demo/`: `DemoService` (cache first, then Claude when there is a key and the visitor is under the limit, else the free engines, with a notice), the per-IP rate limiter, the LRU cache, and `cache.json` (precomputed sample results from `pnpm demo:cache`).
  - `prompts/`: versioned Claude prompts for the demo (`match.v1`, `draft.v1`, `resume-profile.v1`).
  - `evals/`: labeled cases (strong / partial / none) for every sample profile × sample job, run against the keyword matcher and against hand-written Claude fixtures in `core/fixtures/claude/`.
- **Worker** (`worker/`): TypeScript, runs once a day (hour and minute in `outcome.settings.json`, default 6:00 local). Steps, in order:
  0. **Discover**: `worker/src/discovery/yc.ts` checks hiring YC startups (team size `YC_TEAM_SIZE`, default 11-500, from the public yc-oss mirror of YC's directory) for an Ashby, Greenhouse or Lever board and adds each one found as an enabled source with origin `yc`. A board counts only with proof: the company's own site links it (robots.txt respected), or its postings mention the company's website. A matching name alone is not enough. Up to `YC_DISCOVERY_MAX_PER_RUN` companies per run; misses are rechecked after 30 days; each check is recorded in `discovery_checks`. An existing source for the same board is left as it is.
  1. **Ingest**: pull postings from sources (Greenhouse, Ashby and Lever public job-board APIs, HN Who's Hiring, and the remote-only boards Remotive, Remote OK, Jobicy and Himalayas, each credited with "via …" and a link back per its terms; Himalayas is searched by role, not read in bulk), normalize, de-duplicate by content hash. Source types can be switched off in `outcome.settings.json` (`sources.enabled`). `worker/src/sources/job-source.ts` exposes each board as a core `JobSource`.
  2. **Rank locally (free)**: `worker/src/ranking/` scores every new posting against `profile_facts` with no API calls: local embeddings (bge-small via Transformers.js) match requirement lines to profile facts, BM25 adds keyword overlap, and rules read seniority, location and pay against the `preferences:` section of profile.yaml. Same output shape as Claude's. Stored in `scores` with model `local:…` and prompt version `ranker.vN`; bump `RANKER_VERSION` when ranking logic changes.
  3. **Score fit with Claude**: Claude scores the best-ranked postings (at most `SCORING_MAX_PER_RUN`, default 0 = off) against `profile_facts` with tool use. Output: overall score 0–100, sub-scores (skills, seniority, domain, location, pay), reasons that cite the posting line and the profile fact used.
  4. **Draft outreach**: for scores of 75 and up, find a contact and draft a short email; pick the best resume version.
  4a. **Inbox** (`db/src/inbox.ts`): see Inbox watcher below. Runs before 4b so a reply stops follow-ups the same morning.
  4b. **Follow-through** (`db/src/outreach.ts`): for each application marked applied, drafts outreach to a contact named on the posting, then follow-ups 5 and 12 weekdays later (the second only if the first was sent). Drafts wait in the Outbox. Writing goes through a `DraftWriter`: `template.v1` now, Claude later.
  5. **Notify**: email one morning digest of new matches (score ≥ `MATCH_THRESHOLD`, default 60, posted within `MATCH_MAX_AGE_HOURS`, default 24, by the board's own publish date, and not in an earlier digest; at most `MATCH_DAILY_LIMIT`, default 20, best first, which also caps Today) through the Gmail API, to the user's own address only (`worker/src/gmail/`, setup in `docs/gmail-setup.md`). The email is rendered by core's `renderDigest` and delivered through a `Notifier`. Each attempt is recorded in `digests`.
- **Web app** (`web/`): Next.js. One app, two modes, chosen by `OUTCOME_MODE`.
  - **Private review app** (`web/app/(app)/`, the default mode, listening on 127.0.0.1 only because server actions have no login). Screens: Today; Match detail (`/match/[id]`) with the apply packet: an Apply button that opens the company's own application form (Ashby and Lever give a direct form link, stored as `postings.apply_url`), the recommended resume, the applicant's details and drafted answers to copy, and an "I submitted it" button that records the application and drafts outreach; the Outbox (`/outbox`), where drafts are edited and sent one click at a time (Open in Gmail until Gmail is connected), with reply drafts showing the email they answer; and the Pipeline (`/pipeline`), applications by stage with their last reply, where a stage can be changed by hand. Planned: Profile, Analytics, Sources and settings. Drafts come from `db/src/apply.ts`, `db/src/outreach.ts` and `db/src/inbox.ts` (no Claude call).
  - **Public demo** (`web/app/(demo)/`, `web/app/api/demo/`, `web/components/demo/`): landing page at `/` (served from `/welcome`), the flow at `/demo` (pick a sample profile or paste a resume → matches with reasons → outreach draft and tailored bullets → approve or reject), the tracker at `/demo/tracker` with "Preview my morning email". Stateless: the tracker lives in the visitor's localStorage. With `OUTCOME_MODE=demo`, `web/proxy.ts` and the `(app)` layout return 404 for every private route and refuse every server action.
- **Inbox watcher** (`db/src/inbox.ts`, step 4a of the worker, before follow-through): reads Gmail (read-only scope) for replies about applications marked applied. Searches only for mail from people and domains the user wrote to or that the posting names, or naming the company; reads headers first and opens an email only once it is tied to one application (thread, sender, domain, or company name from the company or its ATS). Sorts it through a `ReplyClassifier` (`rules.v1` now, Claude later): interview, question, rejection, acknowledgment, other. Interview moves the application to interviewing, rejection to rejected; any human reply discards waiting follow-ups and stops new ones. Interview and question replies get a reply draft in the Outbox (same Gmail thread, `In-Reply-To` set); a `[[…]]` placeholder must be filled in before Send works. Stores only matched emails, in `inbox_messages`, and events. The morning digest lists replies first.
- **Database**: Postgres, one schema shared by worker and the private web app via `db/`. The demo uses no database.

## Configuration

- `.env` (gitignored; copy `.env.example`): secrets and per-machine values. `ANTHROPIC_API_KEY` is bring-your-own; without it everything runs on the free engines.
- `outcome.settings.json` (committed, no secrets): models (matching, drafting, resume), demo limits, output token caps, schedule, enabled source types. `MATCH_MODEL`, `DRAFT_MODEL`, `RESUME_MODEL`, `DEMO_LIVE_PER_HOUR` and `DEMO_REQUESTS_PER_HOUR` override it.
- `profile.yaml` / `profile.json` (gitignored): the user's own profile, written by `pnpm run init` or by hand from `profile.example.yaml`. `sources.yaml`: job boards to watch.

## Stack

TypeScript (strict), Node 22, Next.js 16 (App Router; middleware is `proxy.ts`), Postgres 16, Drizzle ORM and migrations, Zod for all external data, Anthropic TypeScript SDK (`@anthropic-ai/sdk`, structured outputs via `messages.parse`), Vitest, Playwright, Biome (lint). Local dev with Docker Compose. pnpm workspace: `core`, `db`, `worker`, `web`. The demo deploys to Vercel.

## Data model

profile_facts, resume_versions, sources, postings, scores, outreach_drafts, applications, events, runs, digests, discovery_checks, settings, contacts, inbox_messages. `outreach_drafts` holds outreach, follow-ups and replies with status draft, sent or discarded. `applications.status` is opened, applied, interviewing or rejected. `settings.applicant` holds contact details for forms (from `applicant:` in profile.yaml); it is kept out of profile_facts so it never reaches ranking or Claude. `sources.origin` is `config` (sources.yaml) or `yc` (discovered). Every Claude call records model, input and output tokens and cost on its row or in `runs`.

## Rules (never break these)

- Never send an email without the user's click. Outreach and follow-ups are drafts in the review app's Outbox; one is sent (through the user's Gmail) only when they click Send on that draft. Nothing goes out on a schedule. The only automatic email is the morning digest to the user's own address.
- The public demo never sends anything and never touches real data: no Gmail, no database, no `DATABASE_URL` or Gmail tokens in its environment. Its digest is a preview only.
- The private review app must never be reachable on the public deployment. Keep every private route behind the `OUTCOME_MODE=demo` 404 (and its e2e test).
- Never submit an application. The Apply button opens the company's own form; the user fills it in and clicks Submit there. The app only records what it is told.
- Contacts come from the company's team page or the hiring team or job poster named on the posting. Do not scrape LinkedIn, in the worker or in the demo's pasted links: at most, generate a LinkedIn search link to open.
- Respect each source's terms and rate limits; use public APIs, not scraping, wherever one exists.
- The profile is data. Personal details live only in gitignored files (`profile.yaml`, `profile.json`, `resumes/`, `.env`); samples, seeds, tests and screenshots use fictional people. Contact details never reach ranking or Claude.
- Secrets live in `.env` only (`ANTHROPIC_API_KEY`, `DATABASE_URL`, Gmail OAuth). Never commit or print them; keep `.env.example` current.
- Validate every external payload (job APIs, pasted pages, Claude output) with Zod before it is stored or shown.
- Claude prompts live as versioned files (`worker/prompts/` for the worker, `core/src/prompts/` for the demo), and each result stores the prompt version or engine that produced it.
- Paid Claude calls (live runs, `pnpm demo:cache --claude`, `pnpm evals:record`, `pnpm fixtures:record-claude`) only with the user's go-ahead. Tests, evals and CI use recorded or hand-written fixtures.

## Commands

Use Node 22 (`nvm use`, see `.nvmrc`).

- `pnpm run init`: create your profile from a plain-text resume (`--resume path`, `--yes`); writes `profile.json` and `profile.yaml` and asks before replacing one
- `docker compose up -d`: start Postgres (host port 5433)
- `pnpm db:migrate`: run migrations
- `pnpm db:generate`: generate a migration after changing `db/src/schema.ts`
- `pnpm db:seed`: load `profile.yaml` and `sources.yaml` into the database
- `pnpm worker:run`: run one full worker pass now (`--no-score` to ingest only, `--no-claude` to rank without Claude, `--no-digest` to skip the email, `--no-inbox` to skip reading Gmail for replies, `--no-discover` to skip YC discovery, `--limit N` to have Claude score up to N)
- `pnpm schedule:install` / `schedule:uninstall` / `schedule:status`: the macOS launchd job that runs `scripts/daily-run.sh` (starts Docker and Postgres, then `worker:run`) daily at the time in `outcome.settings.json`; logs in `logs/`
- `pnpm gmail:auth`: sign in to Gmail (send and read-only) for the digest, the Outbox and the inbox watcher; again every 7 days while the Google app is in Testing (see `docs/gmail-setup.md`)
- `pnpm dev`: run the private review app at http://127.0.0.1:3000 (bound to localhost: server actions have no login); the demo is at /demo. `OUTCOME_MODE=demo pnpm dev` runs the public demo only
- `pnpm build`: build the web app (`OUTCOME_MODE=demo pnpm build` for the demo)
- `pnpm test`: run unit tests (in-memory PGlite; no Docker or network needed)
- `pnpm typecheck`: typecheck every package
- `pnpm lint`: Biome, warnings fail
- `pnpm evals`: match quality on the labeled cases, keyword matcher and Claude fixtures (free); `--live` in `core` runs Claude for real (paid)
- `pnpm e2e`: Playwright against the built demo on 127.0.0.1:3100 (run `OUTCOME_MODE=demo pnpm build` first); `BASE_URL=https://outcomeagent.app pnpm e2e` tests a deployment; `SCREENSHOTS=1` refreshes `docs/screenshots/`
- `pnpm run deploy`: deploy the public demo to Vercel (`vercel login` first); uploads only what `.vercelignore` allows and sets production env vars from `.env` without printing them
- `pnpm demo:cache`: rebuild `core/src/demo/cache.json` with the free engines (`--claude` for Claude, paid); rerun after changing matching or drafting
- `pnpm --filter @outcome/core evals:record`: replace the Claude eval fixtures with real responses (paid)
- `pnpm fixtures:record-claude`: replace the worker's Claude test fixture with a real recorded response (one paid API call)

Keep this list accurate as scripts change.

## How to work in this repo

- Build one milestone at a time; finish it with tests before starting the next.
- Small commits with clear messages. CI (`.github/workflows/ci.yml`) runs typecheck, lint, tests, evals, the demo build and e2e.
- Write tests for parsing, de-duplication and scoring output validation. Use recorded fixtures, not live APIs, in tests.
- Wrap existing behavior in adapters rather than rewriting it.
- Log product choices made without asking in `DECISIONS.md`.
- When unsure about a product decision, ask the user instead of guessing.

## Milestones

1. Profile store, one Greenhouse source, ingest + de-dupe, Claude fit scoring, results visible in a simple Today page. **Done**, plus free local ranking. Claude scoring is built and tested against a hand-written fixture; checking it against the live API (`pnpm fixtures:record-claude`, then a run with `SCORING_MAX_PER_RUN` above 0) is deferred until Claude gets turned on.
2. All job sources, threshold, morning email digest.
3. Outreach drafts saved to Gmail, resume version selection, Match detail page.
4. Inbox watcher, Pipeline page, Analytics (reply rate by resume version).
5. Deploy. The public demo goes to Vercel at outcomeagent.app (see `PLAN.md` and `DECISIONS.md`); where the self-hosted worker runs is still open (VPS with Docker Compose is the current plan).
