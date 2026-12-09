# Claude fixtures

`fit-score-fullstack.json` is a Messages API response (`BetaMessage`) to the fit-score
prompt, for posting 5174743008 ("Senior Software Engineer, Full-stack") in
`../greenhouse/anthropic-jobs.json`, scored against `profile.example.yaml`.

It is **hand-written in the exact response shape**: no Anthropic credentials were
available when it was created. Its quotes are real lines from the posting and its fact
keys are real keys from the example profile, so it exercises citation checking.

To replace it with a real recorded response (one API call, a few cents):

    pnpm fixtures:record-claude

The tests assert on structure, not on the exact scores, so a recorded response should
pass them. If it doesn't, the difference is worth reading before changing the test.
