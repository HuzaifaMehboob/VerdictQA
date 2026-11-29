# Sprint 1 retro (weeks 1–2: test engine CLI)

## What shipped

| Story | What                                                       | Status |
| ----- | ---------------------------------------------------------- | ------ |
| QA-1  | Monorepo, lint/format/typecheck, CI on Node 22 and 24      | Done   |
| QA-2  | Config schema (`qa.config.yaml` + env secrets)             | Done   |
| QA-3  | `qa ticket` reads Jira (ADF → text → criteria)             | Done   |
| QA-4  | `qa parse`: criteria → JSON with Haiku, vague flag, retry  | Done   |
| QA-5  | `qa generate`: one Playwright test per criterion with Opus | Done   |

**Done when:** all 5 demo tickets have generated test files, and **19 of 19**
tests pass against the demo app after two rounds of prompt changes (see
[prompt-notes.md](prompt-notes.md)).

## Keep

**Fixing prompts, not tests.** Every failure in round 1 came from a gap in the
prompt: the model couldn't see the page, and hidden DOM elements still matched
its locators. Fixing the prompt fixed whole kinds of failure at once (6
failures → 1 → 0), where editing tests by hand would have fixed one test each.
Breaking the app on purpose showed the tests catch real regressions.

## Change

**Run against real Jira, not only the Markdown copy.** The Jira `PD` project
didn't exist yet, so week 2 ran on `docs/jira-tickets.md` through `--tickets`.
Next sprint: create `PD`, add the tickets, set `JIRA_API_TOKEN`, and run
`qa generate PD-1` from Jira end to end. Also deploy the demo app on Vercel and
run the tests against the preview URL instead of localhost.

## Velocity

5 of 5 stories finished. **Points finished: \_\_ / \_\_** (fill in from the GitHub Project board).

## Open items for sprint 2

- [ ] Create the Jira `PD` project and add PD-1 to PD-5
- [ ] Vercel deployment of `apps/demo`, then point `target.stagingUrl` at it
- [ ] Record the 1–2 minute demo: ticket in Jira → `qa generate` → test files → `npx playwright test`
- [ ] Plan sprint 2 on the GitHub Project board
- [ ] Usage tracking (`usage.maxPerRun`) is planned for week 4. Each call's time and list-price cost are already logged.

---

# Sprint 2 retro (weeks 3–4: run and triage)

## What shipped

| Story | What                                                                   | Status |
| ----- | ---------------------------------------------------------------------- | ------ |
| QA-6  | `qa run`: Playwright from code, run folders, ✓ / ✗ per criterion       | Done   |
| QA-7  | Reuse unchanged specs by criteria hash, `--regenerate`                 | Done   |
| QA-8  | Triage with Sonnet (screenshot included) and one repair rerun          | Done   |
| QA-9  | Usage per step, `usage.maxPerRun` call cap, `usage.json`               | Done   |
| QA-10 | `qa run --ticket … --url …`: the whole flow, exit code 1 on a real bug | Done   |

Also done: the demo app on Vercel, and testing protected previews with the
bypass secret.

## Keep

**Checking every "done" against the real thing.** Each check ran against the
real Vercel preview or production, not only unit tests. Doing that caught two
bugs that unit tests alone had missed: the run folder could be missing in week
3, and the usage cap threw away finished verdicts in week 4.

## Change

**Work out the infrastructure before the week that needs it.** Vercel's login
on previews and Vercel not creating GitHub deployments only came up in the
middle of week 3. Week 6 needs `deployment_status` events from GitHub, so
check before then how Vercel will report preview URLs.

## Velocity

5 of 5 stories finished. **Points finished: __ / __** (fill in from the GitHub Project board).

## Open items for sprint 3

- [ ] Record the demo: `qa run` against the buggy preview shows the bug as a real bug
- [ ] Create the Jira `PD` project and run from real Jira (the `--tickets` file is still in use)
- [ ] Week 6: find out how to get preview URLs (Vercel posts commit statuses, not GitHub deployments)
- [ ] Plan sprint 3 on the GitHub Project board (needs `gh auth refresh -s project`)

---

# Sprint 3 retro (weeks 5–6: GitHub App)

## What shipped

| Story | What                                                                    | Status |
| ----- | ----------------------------------------------------------------------- | ------ |
| QA-11 | GitHub App, signed webhooks, `ready-for-qa` label and new-commit events | Done   |
| QA-12 | Test URL: Vercel preview via Vercel's API, then staging, then skip      | Done   |
| QA-13 | Jira key from the branch name or PR title                               | Done   |
| QA-14 | SQLite jobs table and a worker with crash retries                       | Done   |
| QA-15 | One PR comment per run, updated in place; skip comments                 | Done   |

## Keep

**Checking the plan's assumptions against the real systems early.** Testing in
week 5 showed that Vercel creates no GitHub deployments here, so week 6 used
Vercel's API instead of building on `deployment_status` events that would never
arrive.

## Change

**Make the demo branch produce a real preview.** Test PR #5 only has empty
commits, so Vercel skips building it. To demo the preview path, use a PR that
changes `apps/demo`.

## Velocity

5 of 5 stories finished. **Points finished: \_\_ / \_\_** (fill in from the GitHub Project board).

## Open items for sprint 4

- [x] Set `VERCEL_TOKEN` and check the preview lookup live (PR #8, planted-bug preview)
- [ ] Record the demo: label PR → wait → comment appears
- [ ] Plan sprint 4 (weeks 7–8)

---

# Sprint 4 retro (weeks 7–8: Jira and storage)

## What shipped

| Story | What                                                                | Status |
| ----- | ------------------------------------------------------------------- | ------ |
| QA-17 | Drizzle + SQLite: repos, jobs, runs, results, artifacts; runs saved | Done   |
| QA-16 | Run summary posted on the Jira ticket                               | Done   |
| QA-18 | Screenshots in `data/artifacts`, served by the API, linked from PRs | Done   |
| QA-19 | `target.productionUrls` guard and read-only smoke mode              | Done   |
| QA-20 | AES-256-GCM encrypted credentials, masked logs, leak scan           | Done   |

## Keep

**A real leak scan, not just a review.** Searching every secret value across the
repo, its history, run folders and logs found that Playwright copies the bypass
header into its JSON reports. Reading the code would not have shown that.

## Change

**Traces need a decision.** `trace.zip` files still record the bypass header,
and Playwright cannot redact it. They're local and never served, but before the
data folder becomes a Docker volume, decide whether to keep traces, delete them
after triage, or turn them off for protected previews.

## Velocity

5 of 5 stories finished. **Points finished: \_\_ / \_\_** (fill in from the GitHub Project board).

## Open items for sprint 5

- [ ] Record the demo: production URL refused, smoke run passing, a screenshot opening from the PR comment
- [ ] Decide on traces (see Change)
- [ ] Remove `JIRA_API_TOKEN` from `.env`; it is stored encrypted now
- [ ] Plan sprint 5

---

# Sprint 5 retro (weeks 9–10: dashboard)

## What shipped

| Story | What                                                                 | Status |
| ----- | -------------------------------------------------------------------- | ------ |
| QA-21 | GitHub login, sessions, protected API                                | Done   |
| QA-22 | Repos page with a switch per repo; repos start switched off          | Done   |
| QA-23 | Runs list with filters and pages                                     | Done   |
| QA-24 | Run detail: criteria, reasons, screenshots, test code, usage, Re-run | Done   |
| QA-25 | Settings per repo, one Zod schema for form, API and worker           | Done   |

## Keep

**Doing the demo for real.** Clicking through it found three bugs the tests did
not: Re-run sent an empty JSON body, the worker could not find the preview of
an older commit, and a `.gitignore` line hid the runs pages from Tailwind.

## Change

**Unit tests mocked the edges that broke.** The Vercel test checked only the
latest 20 deployments, and the API tests never went through the browser
client. Next sprint, try one dashboard → API → worker check per story.

## Velocity

5 of 5 stories finished. **Points finished: \_\_ / \_\_** (fill in from the GitHub Project board).

## Open items for sprint 6

- [ ] Re-queue jobs left `running` when the worker restarts
- [ ] Try the dashboard with a second GitHub account
- [ ] Decide on traces (from sprint 4)
- [ ] Remove `JIRA_API_TOKEN` from `.env`; it is stored encrypted
- [ ] Plan sprint 6
