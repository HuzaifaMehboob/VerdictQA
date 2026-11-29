# Log

What changed each week, and what was verified.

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
