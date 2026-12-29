# Plan: reusable tool and public demo

## Where things stand

Outcome Agent is a pnpm workspace with three packages:

- **`db/`**: Postgres schema (Drizzle), the profile and sources file loaders (Zod), and the human-in-the-loop logic: apply packets, outreach drafts and follow-ups, the Gmail client, and the inbox watcher.
- **`worker/`**: the daily run. It discovers boards, ingests from 9 source types, ranks locally (embeddings + BM25 + rules), scores with Claude (off by default), drafts outreach, reads replies and sends the morning digest through Gmail.
- **`web/`**: the Next.js review app (Today, Match detail, Outbox, Pipeline). It is bound to 127.0.0.1 because its server actions have no login.

## What is specific to one person

| Where | What | Change |
|---|---|---|
| `profile.yaml` (gitignored) | experience, preferences, applicant details | Already data. Add a typed public profile format, 3 sample profiles and resume-to-profile. |
| `.env` (gitignored) | Gmail address and tokens, thresholds | Already config. Document in `.env.example`. |
| `sources.yaml` | the boards one person chose | Config. Keep it as the example list. |
| `scripts/schedule.sh` | 6:00 daily, hardcoded | Read `schedule` from `outcome.settings.json`. |
| `worker/src/digest.ts` | `http://localhost:3000` links | Read `APP_URL`, with localhost as the default. |
| `CLAUDE.md`, `README.md` | written in the first person, for one user | Rewrite for any user. |
| `worker/test/ranking.test.ts` | a real city in test data | Use a neutral city. |

## Order of work (adjusted to what exists)

1. **Profile as data.** New package `core/` (pure TypeScript, no database, no Node-only APIs, so it runs on Vercel and in tests):
   - `ProfileSchema`: contact, target roles, locations, remote preference, salary floor, skills, experience entries.
   - 3 sample profiles.
   - `profileFromResume()` (Claude, structured output, validated with Zod).
   - `toProfileFile()` converts a profile into the existing `profile.yaml` format, so the worker keeps working unchanged.
2. **Adapters.**
   - `JobSource`: `SampleJobsSource` (15 postings), `PastedJobSource` (one link or pasted text; Greenhouse, Lever and Ashby links go through their public APIs; LinkedIn is refused), and `WorkerDatabaseSource` (the existing pipeline's postings).
   - `Notifier`: `GmailDigestNotifier` (the existing digest) and `DigestPreview` (the same renderer, shown in the browser).
   - The digest renderer moves to `core/`, so both use one function.
3. **Public demo** in the same Next.js app, at `/` and `/demo`, enabled by `OUTCOME_MODE=demo`:
   - Stateless, with no database. The tracker lives in the browser's localStorage.
   - The private review app's routes return 404 in demo mode.
   - Matching: `KeywordMatcher` (free, deterministic) or `ClaudeMatcher` (cheap model). Drafting: `TemplateDrafter` or `ClaudeDrafter` (stronger model).
   - Sample-profile results are precomputed and served from the cache.
   - Per-IP rate limit, input-size and `max_tokens` caps. If Claude is unreachable or rate-limited, the app falls back to the cache or the keyword matcher.
4. **Self-hosting.**
   - `outcome.settings.json` (models, demo limits, schedule, enabled sources) and `.env.example`.
   - `pnpm run init`: an interactive prompt that writes `profile.yaml`.
5. **Quality.**
   - Biome lint.
   - Unit tests for the schema, adapters and matching.
   - An eval set (profiles × postings → strong, partial or none) run in Vitest with recorded Claude responses.
   - Playwright end-to-end tests of the demo.
   - GitHub Actions CI.
   - CLAUDE.md update.
6. **Deploy.** Vercel production, the `outcomeagent.app` domain with `www` redirecting to it, DNS on Cloudflare (set to DNS only), and Playwright run against the live site.
7. **README** with screenshots taken by Playwright.

Each goal is committed separately and pushed to the `public-demo` branch.
