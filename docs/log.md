# Log

What changed each week, and what was verified.

## Week 6 · Test a real PR end to end (QA-12, QA-14, QA-15)

**Done when:** "you label a PR and the results comment appears without you
doing anything else." Met on test PR #5.

- **Jobs (QA-14):** webhooks add rows to a SQLite `jobs` table (Node's built-in `node:sqlite`; Drizzle comes in week 7). `apps/api/src/worker.ts` takes the oldest queued job, one at a time. A crash retries up to 2 more times, then the job is marked failed and the PR is told.
- **Test URL (QA-12):** Vercel creates no GitHub deployments here (confirmed in week 5), so the preview comes from **Vercel's API**: the deployment whose `githubCommitSha` is the PR's commit, waited for while it builds. The fallback is `target.stagingUrl`, then skip. Unsafe targets are refused.
- **Running:** `tests/qa/` is read at the PR's commit through the GitHub contents API into `runs/jobs/<id>/`, and the worker calls the same `runTickets` as `qa run`. The engine now points Playwright's `testDir` at whatever folder the specs are in.
- **Comment (QA-15):** one comment per PR, posted as the App: ✓ / ✗ / ⚠, triage reasons, failure screenshot paths (served properly in week 8) and usage. Later runs update it, using a hidden marker. A missing Jira key, or no test URL, gets a short comment.

### Verified

| Check                                                                           | Result                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Re-label PR #5 `ready-for-qa` with the API, smee and worker running             | Job 1 was queued, the worker tested `https://verdictqa.vercel.app` (staging) with the 10 files of `tests/qa` at `2d78b0a`, and **verdictqa-dev[bot]** commented "✓ all 4 of 4 criteria passed"                              |
| Re-label again                                                                  | Job 2 **updated the same comment** (same id, new run id), no second comment                                                                                                                                                 |
| **Vercel preview, live:** label PR #8 (the planted-bug branch, title "PD-2: …") | The worker found the preview of `2cd2a6d` through Vercel's API, tested it through the protection bypass, and commented **"✗ 1 real bug found"**: AC4, item still listed after confirming the delete. 1 model call (repair). |
| No ticket, no test URL, crash retries, update vs create                         | Unit tests (job store, worker, URL resolution, comment)                                                                                                                                                                     |

PR #5's commits are empty, so Vercel skipped (CANCELED) their builds, and the worker correctly fell back to staging there.

## Week 5 · Connect GitHub (QA-11, QA-13)

**Done when:** "labelling a PR `ready-for-qa` in the demo repo logs 'run
queued for PD-12' on your laptop." Met, with the real GitHub App.

- **API (`apps/api`):** NestJS on Fastify. `GET /health` returns `ok`, and the API imports `@qa/engine` from the workspace. `@qa/shared` isn't needed yet; it comes in week 6 with the config.
- **Webhooks (QA-11):** `POST /webhooks/github` checks `X-Hub-Signature-256` with `@octokit/webhooks` and rejects failures with 401. `pull_request.labeled` with `ready-for-qa`, and `synchronize` while the PR has that label, queue a run. Everything else is ignored.
- **Jira key (QA-13):** `findIssueKey` in the engine, branch name first, then title (regex `[A-Z][A-Z0-9]+-d+`). No key: a warning is logged and the "No Jira ticket found" comment is planned for week 6.
- **GitHub App:** `VerdictQA Dev`, installed on this repo only. The webhook URL is a smee.io channel forwarded to localhost by `npm run smee -w apps/api`.

### Verified

| Check                                                                 | Result                                                                         |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Label test PR #5 (`feature/PD-1-webhook-test`) `ready-for-qa`         | `run queued for PD-1 · HuzaifaMehboob/VerdictQA#5 · commit 0ada8ff… · labeled` |
| Push a commit to the labelled PR                                      | `run queued for PD-1 · … · commit 2d78b0a… · synchronize`                      |
| The `opened` event of the same PR                                     | Ignored (`pull_request.opened is not handled`)                                 |
| Unsigned or tampered requests (unit tests and a local signed request) | 401, nothing queued                                                            |

**Week 6 risk, confirmed:** the Vercel preview of PR #5 built, but the repo has
**0 GitHub deployments** and the app got **0 `deployment_status` events**. Vercel
only posts a commit status, and its link goes to the Vercel dashboard, not the
preview. Week 6 Session 1 needs another way to find the preview URL.

## Week 4 · Explain failures and track usage (QA-8, QA-9, QA-10)

**Done when:** "the demo run reports the planted bug as a real bug and prints
total usage." Met.

- **Triage (QA-8):** each failure goes to `models.repair` (Sonnet) with the criterion, the test, Playwright's error, call log and element snapshot (`error-context.md`), and the failure **screenshot as an image**. Claude Code takes images through `--input-format stream-json` with no tools enabled. The answer is `{ verdict, reason, fixedTest? }`, validated with Zod. An unusable answer, including an unusable fixed test, gets one retry.
- **One repair (QA-8):** for a broken test, the fix replaces it in the spec and only that criterion is rerun (`--grep` on its tag). Pass: the fix is kept. Fail: the original is restored and the criterion is reported as "test could not be repaired". Never more than one rerun.
- **Usage (QA-9):** every call's tokens and list-price cost are recorded per step (parse, plan, repair). `usage.maxPerRun` caps **model calls** per run. When the cap is reached, the run keeps its finished verdicts, marks the rest "could not triage", reports "Stopped early", and saves `usage.json`.
- **`qa run` (QA-10):** `--ticket` (repeatable) and `--url` work as in the plan. Output is ✓ pass, ✗ real bug, ⚠ vague or unrepaired, then the totals and usage. Exit code 1 on a real bug.
- **Cleanup:** the retry-once logic shared by parse, plan and triage is now one helper (`answer.ts`).

### Verified

| Check                                                            | Result                                                                                                                                        |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Bug preview, `--ticket PD-2 --ticket PD-3 --url <preview>`       | **AC4 and AC3: real bug**, with reasons citing the screenshot ("1 item, 1 open"). Usage: 2 of 50 calls (repair 2), about $0.03. Exit code 1.  |
| A test broken on purpose (wrong button name), against production | Triage said broken test, the fix passed its single rerun and was saved, and the spec ended byte-identical to the original                     |
| `maxPerRun: 1` on the bug preview                                | First verdict kept, the second failure marked "could not triage: usage cap reached", "Stopped early" printed, `usage.json` saved, exit code 1 |
| Production, all tickets                                          | 19 of 19 passed, 0 model calls, exit code 0                                                                                                   |

## Week 3 follow-up · Protected Vercel previews

The demo is on Vercel (`https://verdictqa.vercel.app`, Root Directory
`apps/demo`), and all 19 tests pass against it. Branch previews sit behind
Vercel Deployment Protection, so the tests saw only a login redirect.

- `VERCEL_AUTOMATION_BYPASS_SECRET` (in `.env`) is sent as Vercel's bypass header by both the engine (page snapshot and checks) and `playwright.config.ts` (the browser).
- `qa generate` and `qa run` first check whether the URL redirects to Vercel's login (or gets a 401 from Vercel), and stop with instructions if so. Verified: without the secret, the protected preview fails in 2 s with the setup steps; production still passes 19 of 19.
- **Week 3 Session 4 on a real Vercel preview:** with the secret set, `qa run --all` against the `demo/planted-bug-delete` preview failed **PD-2 AC4 and PD-3 AC3** and passed the other 17. The screenshot shows the item still in the list after confirming the delete. Production, with the same headers, passes 19 of 19.

## Week 3 · Run the tests (QA-6, QA-7)

**Done when:** "the second run of the same ticket skips the AI completely,
and the planted bug shows as a failed criterion with a screenshot." Both are
met.

- **`qa run <KEY...>`** runs each ticket's spec with Playwright's JSON reporter and maps every result back to its criterion through a `[PD-1#AC2]` title tag. The engine adds the tag itself, so the mapping doesn't depend on the model.
- **Run folders:** each run gets `runs/<runId>/` with `results.json` (one entry per criterion: status, time, error, screenshots, trace), the raw `playwright.json`, and an `artifacts/` folder. Screenshots are always on; traces are kept for failures. The terminal prints ✓ / ✗ per criterion, and the exit code is 1 if anything failed.
- **Reuse:** `generate` writes `tests/qa/<KEY>.meta.json` with a SHA-256 of the ticket's criteria. Those are the criteria extracted locally, not the AI parse, so checking needs no AI call. A matching hash reuses the spec. A different hash, or `--regenerate`, writes a new one.
- **Safe targets:** `run` only runs against localhost, `target.stagingUrl` or a `*.vercel.app` preview, unless `target.allowProduction: true` is set.

### Verified

| Check                                       | Result                                                                                                                |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Run 1 (no meta yet)                         | 5 specs generated, 19 of 19 passed, about 2 min                                                                       |
| Run 2, same tickets                         | **5 reused, 0 AI calls**, 19 of 19 passed, 15 s                                                                       |
| `--regenerate PD-2 PD-5`                    | Both regenerated (2 parse + 8 plan calls), 8 of 8 passed                                                              |
| Planted bug: confirming delete does nothing | **PD-2 AC4 and PD-3 AC3 failed**, 17 passed. The screenshot shows the item still in the list after the dialog closed. |

The planted bug is on the local branch `demo/planted-bug-delete`. It was
tested against the local demo app, because the demo isn't on Vercel yet. Once
Vercel is connected, push that branch and run
`qa run --all --tickets docs/jira-tickets.md --base-url <preview URL>`.

### Cleanup

- `claude.ts` and the Playwright runner share one process helper (`process.ts`).
- CLI output moved to `format.ts`, and each command has its own small handler.
- The test prompt now forbids `getByTestId` (see [prompt-notes.md](prompt-notes.md), round 4).

## Week 2 · Let the AI write tests (QA-4, QA-5)

`qa parse` (Haiku) and `qa generate` (Opus) turn tickets into
`tests/qa/<KEY>.spec.ts`. 19 of 19 pass after two rounds of prompt changes,
recorded in [prompt-notes.md](prompt-notes.md). Retro: [retro.md](retro.md).

## Week 1 · Project setup and Jira (QA-1 to QA-3)

Monorepo, CI, config schema, the demo app, and `qa ticket` reading Jira.
