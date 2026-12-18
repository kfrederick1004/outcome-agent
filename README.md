# Outcome Agent

**An AI job-search agent that finds the jobs that fit you, shows its reasoning, drafts the outreach, and then waits for your approval.**

**[Try the demo →](https://outcomeagent.app)** No sign-up. Pick a sample person or paste your own resume. Nothing is ever sent.

![Landing page](docs/screenshots/1-landing.png)

Outcome Agent handles the repetitive parts of a job search: finding postings, judging fit, drafting outreach and following up. You keep every decision. It never sends an email or submits an application on its own.

## The demo

1. **Pick a profile.** Choose one of three fictional people (full-stack engineer, product designer, freelance data contractor) or paste a plain-text resume.
2. **See the matches.** Every job gets a score and a verdict (strong, partial, none). For each requirement, the reasons show which past role meets it and what's missing.
3. **Read the draft.** For a match worth pursuing, the agent writes a short email to the contact the posting names, plus resume bullets tailored to that job.
4. **Approve or reject.** Approved jobs go to a tracker that stays in your browser.
5. **Preview the morning email.** This is the digest the self-hosted version sends each morning, rendered by the same code.

| Matches with reasons | Draft and tailored bullets | Tracker and digest |
| --- | --- | --- |
| ![Matches](docs/screenshots/3-matches.png) | ![Reasons and draft](docs/screenshots/4-reasons-and-draft.png) | ![Tracker and digest](docs/screenshots/5-tracker-and-digest.png) |

You can also paste a job link or job text. Greenhouse, Lever and Ashby links are read through their public APIs. LinkedIn links are refused: the demo asks you to paste the text instead of scraping.

## Human in the loop, by design

- **Nothing sends without a click.** Outreach and follow-ups are drafts. Each one goes out through your own Gmail only when you click Send on it. The only automatic email is the morning digest to your own address. The public demo sends nothing at all.
- **Nothing gets submitted.** Apply opens the company's own form. You fill it in and submit it there.
- **No LinkedIn scraping.** Contacts come from the posting or the company's own site. Job boards are read through their public APIs, within their terms.
- **Your profile is data.** It lives in a gitignored file on your machine. Contact details never reach the ranking or Claude.

## Self-host it

Requires Node 22, pnpm and Docker.

```bash
git clone https://github.com/kfrederick1004/outcome-agent && cd outcome-agent
pnpm install
cp .env.example .env                    # add your own Anthropic key, or leave it empty to run free
pnpm run init --resume my-resume.txt    # builds profile.json + profile.yaml (gitignored)
docker compose up -d                    # Postgres on localhost:5433
pnpm db:migrate && pnpm db:seed         # loads your profile and sources.yaml
pnpm worker:run                         # fetch postings and rank them locally (free)
pnpm dev                                # review app at http://127.0.0.1:3000
```

- **Bring your own key.** With no `ANTHROPIC_API_KEY`, everything runs on free engines: local embeddings for ranking, keyword matching and template drafts. With a key, Claude reviews the best-ranked postings. Set `SCORING_MAX_PER_RUN` to control how many; each costs a few cents.
- **Settings** live in `outcome.settings.json`: models, demo limits, the daily run time and which job boards are on. Job boards to watch are in `sources.yaml`. Secrets go in `.env` only.
- **Daily run.** `pnpm schedule:install` runs the worker every morning on macOS. `pnpm gmail:auth` connects Gmail for the digest, the Outbox and reply tracking (see [docs/gmail-setup.md](docs/gmail-setup.md)).
- **Your own demo.** `OUTCOME_MODE=demo pnpm build` builds the public demo alone, and `pnpm run deploy` puts it on Vercel.

## Architecture

```
core/     portable logic, no database: profile schema, job sources, matchers, drafters,
          resume parsing, the digest renderer, the demo service, prompts and evals
worker/   the daily pipeline: discover boards → ingest → rank locally → score with Claude
          → draft → read replies → follow up → email the morning digest
db/       Postgres schema (Drizzle) and the review app's data logic: apply, outreach, inbox
web/      Next.js. Private review app (Today, Match, Outbox, Pipeline) on 127.0.0.1,
          or with OUTCOME_MODE=demo, the public demo with every private route returning 404
```

- **Adapters everywhere.** `JobSource` (sample jobs, pasted links, Greenhouse, Lever, Ashby, HN and remote boards), `Matcher` (Claude or keyword), `Drafter` (Claude or template) and `Notifier` (Gmail or on-screen preview) are interfaces. The worker and the demo plug in different implementations of the same code.
- **Two models.** Matching uses a cheap model (Claude Haiku 5.5); drafting uses a stronger one (Claude Opus 5.5, with server-side refusal fallbacks). Both are set in `outcome.settings.json`. Every Claude output is validated with Zod.
- **Cost guards on the demo.** Sample results are precomputed and served from a committed cache. Live requests get a per-IP rate limit, input and output token caps, and an LRU cache. If the API is down, rate-limited or not configured, the demo falls back to the free engines and says so.
- **The public site is stateless.** It has no database and no Gmail, and the tracker lives in the visitor's localStorage.

## Evals

`pnpm evals` scores every sample profile against every sample job: 45 cases, each labeled strong, partial or none. It reports a confusion matrix for two engines:

- the keyword matcher: 45 of 45 correct
- Claude, on hand-written mocked responses in `core/fixtures/claude/`: 9 of 9

CI runs the evals on every push, so a change to matching that moves a verdict fails the build. The keyword matcher was tuned on these same cases, so this is a regression guard, not a measure of how it does on new data. `pnpm --filter @outcome/core evals --live` runs Claude on all 45 cases for real (paid), and `evals:record` saves those responses as fixtures.

## Quality

- `pnpm typecheck`, `pnpm lint` (Biome) and `pnpm test` (Vitest, about 250 tests, with an in-memory Postgres and recorded fixtures: no Docker, network or API key)
- `pnpm e2e`: Playwright runs the whole demo flow on desktop and a mobile smoke test, and checks that the private app returns 404 in demo mode. `BASE_URL=https://outcomeagent.app pnpm e2e` runs it against the live site.
- GitHub Actions runs all of it on every push and pull request.

## How I built this with Claude Code

<!-- Fill in: your own account of the process. Suggested prompts below. -->

- **How I worked:** _[placeholder: e.g. a CLAUDE.md with rules the agent must never break, milestone by milestone, tests before each commit]_
- **What Claude Code did well:** _[placeholder]_
- **Where I stepped in:** _[placeholder: product decisions, privacy rules, reviewing drafts of the matcher]_
- **What I learned:** _[placeholder]_

Product choices made along the way are logged in [DECISIONS.md](DECISIONS.md), and the plan is in [PLAN.md](PLAN.md).

## Status

The daily pipeline (discovery, ingestion, local ranking, follow-through, inbox watching, the morning digest) and the review app's Today, Match, Outbox and Pipeline screens are built. Next: analytics on reply rate by resume version.
