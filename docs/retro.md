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
