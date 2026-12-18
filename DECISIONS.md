# Decisions

Choices made while turning Outcome Agent into a reusable tool with a public demo. Where the request was ambiguous, the simplest reasonable option was picked and logged here.

1. **A new `core/` package holds everything the demo needs.** It has no database and no Node-only APIs, so the same code runs in the worker, in Vercel functions and in tests. The worker and the review app keep their existing behavior. Where they gain the new interfaces, they wrap existing code as adapters; nothing is rewritten.
2. **The public profile format converts to `profile.yaml`; it does not replace it.** The existing fact-based `profile.yaml` already keeps personal data out of code (it's gitignored). The new typed `ProfileSchema` (experience, skills, roles, locations, salary floor, contact) is what the demo, the samples and `pnpm run init` use. `toProfileFile()` turns it into the format the worker reads, so the daily pipeline is unchanged.
3. **The demo is stateless.** No database on Vercel. The tracker (approved and rejected jobs) lives in the visitor's browser (localStorage). That keeps one visitor's data away from another's, and away from the owner's real data, with nothing to clean up.
4. **One Next.js app, two modes.** `OUTCOME_MODE=demo` turns on the landing page and the demo, and makes every route of the private review app (Today, Match, Outbox, Pipeline, resume files) return 404. The private app has no login, so it must never be reachable on the public site. Locally the review app works as before, and the demo is still at `/demo`.
5. **Matching has two engines behind one `Matcher` interface.**
   - `ClaudeMatcher` uses the cheap model (`claude-haiku-5-5`).
   - `KeywordMatcher` is free and deterministic: requirement lines are matched to experience highlights and skills with synonyms, plus rules for years, location, remote and pay.
   - The embedding ranker in `worker/` stays the daily engine. It needs a 33 MB model and native ONNX, too heavy for a serverless function.
6. **Drafting uses the stronger model**, `claude-opus-5-5`, with server-side refusal fallbacks (`fallbacks: "default"`); `TemplateDrafter` is the free fallback. Both models are set in `outcome.settings.json` and can be overridden with `MATCH_MODEL` and `DRAFT_MODEL`.
7. **Sample-profile results are precomputed and committed** (`core/src/demo/cache.json`, from `pnpm demo:cache`). The common path makes no API calls. There's no Anthropic key in this environment, so the committed cache comes from `KeywordMatcher` and `TemplateDrafter`, and the UI labels which engine produced each result. Running `pnpm demo:cache` with a key regenerates it with Claude.
8. **Cost guards for live (pasted) requests:**
   - Limits: a per-IP token bucket (10 live requests an hour by default), 12,000 characters of input, and capped `max_tokens`.
   - Repeated inputs come from an in-memory LRU cache keyed by an input hash.
   - Without a key, or on a rate limit or API error, the request falls back to `KeywordMatcher`, so the page never breaks.
   - The rate limit is per serverless instance, not global. That's enough for a portfolio demo; a shared store such as Upstash would make it global and needs an account.
9. **Pasted links:**
   - Greenhouse, Lever and Ashby job links are read through each board's public API.
   - LinkedIn links are refused, with a message asking for the posting text instead.
   - Other links are fetched once, with a 5-second timeout and a 1 MB cap, and reduced to text. If that fails, the visitor is asked to paste the text.
   - Private and loopback addresses are refused (SSRF guard).
10. **Lint is Biome** (one dev dependency, fast, no plugin set), set to recommended rules with the formatter off, so the change doesn't reformat the whole repo.
11. **Evals run in Vitest.**
    - Cases are sample profiles × postings with an expected verdict (strong, partial or none).
    - `KeywordMatcher` is graded live, since it's free and deterministic.
    - `ClaudeMatcher` is graded on hand-written mock responses (`fixtures/claude/match/*.json`). Those mocks test the request, validation and verdict mapping, not Claude's judgment. `pnpm evals:record` replaces them with real responses, which is one paid call per case.
12. **The init command is `pnpm run init`.** Plain `pnpm init` is pnpm's own command for creating a package.json.
13. **Production env vars are limited to what the demo uses.** `OUTCOME_MODE` and `ANTHROPIC_API_KEY` if set, plus the model and limit settings. The local `.env` also holds Gmail OAuth tokens and a localhost `DATABASE_URL`. The demo never sends email and has no database, so copying those to a public deployment would only add risk. They are deliberately not uploaded.
14. **The branch is `public-demo`**, stacked on `milestone-2` (PR #2), so the demo work stays reviewable on its own.
15. **Goals 1 and 2 are one commit.** The profile schema and the adapters live in the same new package and import each other, so splitting them would leave a commit that doesn't build.
16. **The evals guard against regressions; they don't measure quality on unseen data.** The keyword matcher was tuned on these same 45 cases, so 45/45 says it still behaves as designed, not that it generalizes. The honest measure of Claude is `pnpm evals --live`, a paid run on all 45 cases.
17. **Deploys go through `pnpm run deploy` (`scripts/deploy.sh`), not a Git integration.** The Vercel CLI uploads the working folder, which on the owner's machine also holds personal files. So `.vercelignore` is an allowlist (code folders and lockfiles only), with personal files excluded again by name. The project's root directory is `web/` with files outside it included, so the workspace packages build. `www` redirects to the apex through `web/vercel.json`. The DNS records are printed rather than set, because there's no Cloudflare token in `.env`.
