# Log

What changed each week, and what was verified.

## Week 17 · Real PRs and cheaper reviews

**Done when:** large real PRs can be reviewed within a short call budget,
and the free cost wins from the cost plan are in. Both met, live.

- **PRs too large for GitHub's diff:** past 20,000 lines GitHub answers 406 for the `.diff` format. The diff is now rebuilt from the PR files list (found on playdezk-backend #2).
- **File priority:** when the call budget runs short, files named after words in the PR title go first, and tests, assets and data go last. A multi-part review gives one sentence per part instead of repeating a full summary each time.
- **Usage per call:** every model call saves its step, model, duration, input / output / cache read / cache write tokens, turns and cost. QA runs keep it in `usage.json`; reviews in the new `reviews.usage_detail` column.
- **Compact diff prefix:** `+    12 | code` is now `+12|code`, 11.9% smaller on a 101-file diff. File hashes include this text, so each open labelled PR gets one full re-review on its next push (posted findings are still not repeated).
- **className-only hunks** are left out of the prompt; a file with nothing else is skipped. 2.9% smaller on playdezk-admin #2 (190 files), and 2 files need no call. The cost plan's "11%" counted every line touching a className, which overstated it.
- **Triage cache:** a QA failure seen before (same test, criterion and error, digits blanked) reuses its verdict with no model call, and a failed repair is not tried again. The worker keeps it in `data/triage/<owner>/<repo>/`; the CLI next to the spec (git ignored).

### Verified

| Check                                            | Result                                                                                                               |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| PR #8: QA re-run, then the same again            | First: real bug, 1 call (+1 retry on an invalid answer). **Second: "same failure as an earlier run, no model call"** |
| PR #8: `@verdictqa review` with the compact diff | The delete bug found again and recognised as already reported; merge confidence 0/5. 2 calls, ~$0.023                |
| Review usage saved per call                      | `usage_detail` has both calls: Sonnet review (1 turn, 4.3k cache write, $0.022) and Haiku verify (2 turns, $0.001)   |
| Tests                                            | 328 pass                                                                                                             |

### Found along the way

- **The first triage cache did nothing in the worker.** Each job downloads `tests/qa` into a new folder, so the cache next to the spec was gone by the next run. Unit tests reused one folder and missed it; the second live re-run still made a call. Fixed by keeping the worker's cache on the `data` volume.
- The MCP server runs on the host against its own database, so its `rerun` queues a job the Docker worker never sees. Live checks used the PR label instead.

## Week 16 · Review learning and one combined comment

**Done when:** "one PR comment shows both, and a 👎'd finding type stops
appearing in that repo". Both met, live.

- **One PR comment:** the sticky comment now has two sections, QA results and a code review summary (counts, merge confidence, a link to the review, and which Jira acceptance criteria the diff touches). Each flow replaces only its own section (`mergeComment`), and a comment from before week 16 counts as the QA part.
- **Finding kinds:** every finding carries a kind from a fixed list (`missing-await`, `security-injection`, …). An unknown kind counts as `other`, which is never turned off.
- **Learning from reactions:** GitHub has no reaction webhook, so 👍/👎 are read before each review of the repo (its 30 latest comments) and for the whole PR when it closes. A kind with more 👎 than 👍 is turned off for the repo: dropped, named in the prompt, and the verifier rejects the same problem under another label.
- **Addressed at close:** a closed PR queues a feedback-only job. A finding counts as addressed when a later commit changed its file. No model call.
- **Criteria coverage:** with a Jira ticket (key from the branch or title), the review says which criteria the diff touches. This only shows when the diff was actually reviewed.
- **Check Run:** an advisory "VerdictQA review" check (success, or neutral with P0/P1). It is skipped until the App has the Checks permission.
- **MCP `list_findings`;** the Reviews page shows kind, 👍/👎 and addressed.
- **Safety:** steps after the review is posted (comment links, combined comment, check) can't fail the job, so a retry never posts the review twice.

### Verified

| Check                                                                      | Result                                                                                                                                      |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| PR #8: `@verdictqa review` (0 calls, unchanged), then a QA re-run (1 call) | **One comment with both parts**: the QA table on top, the code review section below. The QA re-run kept the review part                     |
| PR #21 (test, do not merge): first review                                  | 2 findings with kinds `missing-await` and `null-dereference`                                                                                |
| 👎 on the `missing-await` comment, then a push with a new missing `await`  | **First try: it came back labelled `error-handling`.** Fixed: the reviewer is told not to relabel, and the verifier rejects relabelled ones |
| After the fix: a push with only a missing `await` in a new file            | **Not reported under any kind.** The summary says "The team turned that kind off for this repo". 1 call                                     |
| Tests                                                                      | 306 pass                                                                                                                                    |

### Found along the way

- GitHub's per-review comments endpoint returns `line: null`, so findings were never linked to their comments. Fixed by reading the PR-wide list, which only showed up live because unit tests fake GitHub. The two findings posted before the fix were linked by hand.
- **The C: drive filled up** (Docker's disk had grown to 19 GB). Docker's disk image was moved to D:, and 8.7 GB of old build cache was cleared.
- Two image builds failed on connection resets during `npm ci`. The Dockerfile now retries npm downloads and keeps the npm cache between builds, so a retry only fetches what's missing.
- With nothing new reviewed, the section listed every criterion as "not reviewed". It now shows coverage only when the diff was read.

## Week 15 · Review rules and settings

**Done when:** "a rule in `rules.md` changes what gets flagged, without a code
change". Met, live: a one-line rule made the reviewer flag a `parseInt` call
the verifier had dropped as too minor the week before.

- **Settings per repo** (shared schema, so `qa.config.yaml`, the API, the worker and the dashboard form validate them alike):
  - `review.enabled`, `onPush`, `strictness` (low, medium or high: which severities go inline);
  - `maxInline`, `ignorePaths` (globs, like .gitignore), and `monthlyCalls`.
  - Every field has a default, so older configs and saved settings still parse.
- **Team rules:** the worker reads `.verdictqa/rules.md` at the PR's head commit through the GitHub API, before deciding what changed. The reviewer and the verifier both get the rules, so a rule can ask for convention findings. The rules (and the strictness) are folded into each file's hash, so changing them makes the next review cover the whole PR. Changes to the rules file itself are not reviewed.
- **Monthly budget:** review calls this calendar month are counted per repo. Past the budget, an explicit request gets a short review saying why, and a push stays quiet. A review never spends more than what is left.
- **Dashboard:** a **Reviews** page (newest first, findings by severity, confidence, calls and cost, a link to the GitHub review) and a **Code review** section on the Settings page. `GET /reviews` only shows repos the user can reach.

### Verified

| Check                                                                       | Result                                                                                                                                                                                                                                                                             |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PR #18: pushed `.verdictqa/rules.md` ("`parseInt` without a radix is a P1") | The push queued a review (label on); new rules meant the file counted as changed. **New P1 "parseInt without radix (team rule)"** on line 51 with the suggestion `parseInt(text, 10)`. The 13 earlier findings were not repeated, and the rules file was skipped. 2 calls, ~$0.028 |
| Tests                                                                       | 286 pass (18 new or changed: globs, strictness, rules, salt, budget, settings, list)                                                                                                                                                                                               |
| `next build`                                                                | `/reviews` builds                                                                                                                                                                                                                                                                  |

### Notes

- Rules are read through the API (not the checkout) because they decide which files count as changed, and that happens before any checkout.
- Python heredoc edits turned some `\n` escapes in template literals into real line breaks. The strings are the same; future edits use the Edit tool for such lines.

## Week 14 · Review signal quality

**Done when:** "re-pushing an unchanged PR costs no model calls" and "a noisy
PR posts at most 10 comments". Both met, live in Docker.

- **Verifier:** after the review, one Haiku call (the `parse` model, with the same read-only tools) checks every finding and drops what it can't confirm. There's no call when there are no findings. The review itself gets the budget first; the verifier only runs if a call is left.
- **Inline cap and severity floor:** only P0 and P1 on diff lines go inline, most severe first, at most 10. P2 findings, findings outside the diff and anything over the cap are listed in the summary (up to 20).
- **No repeats:** findings already posted on the PR (same file, and the same line or title) are dropped and counted ("2 already reported").
- **Only what changed:** each review stores a hash of every reviewed file's diff (`reviews.file_hashes`). The next review skips files whose hash is unchanged, so an unchanged PR makes no call and needs no checkout.
- **Push trigger:** new commits on a PR labelled `verdictqa-review` queue a review. A push that changed nothing new posts nothing. `decideReview` is now separate from the QA decision, so one push can queue both.
- **Suggestions and confidence:** one-line fixes become GitHub `suggestion` blocks (dropped if they could break out of the fence), and the summary shows a 0–5 merge confidence.
- **Budget:** a review stays within `usage.maxPerRun` calls; chunks over the budget are listed as not reviewed and keep no hash, so the next review covers them.

### Verified

| Check                                                                         | Result                                                                                                                                                             |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@verdictqa review` on PR #8 with the new code (no hashes from older reviews) | Sonnet review + Haiku verify (2 calls, ~$0.022). The delete bug was confirmed, then recognised as **already reported**: no duplicate comment. Merge confidence 0/5 |
| `@verdictqa review` on PR #8 again (unchanged)                                | **0 model calls, no checkout**: "1 file unchanged since the last review"                                                                                           |
| PR #18 (test, do not merge): one file with about 14 bugs                      | **Exactly 10 inline** (8 P0 first, then P1), 3 P1 in the summary, **8 with one-click suggestions**, 1 dropped by the verifier. 2 calls, ~$0.026                    |
| Tests                                                                         | 272 pass (14 new or changed for week 14)                                                                                                                           |

### Notes

- Writing the budget test exposed that a budget of 1 call went to the verifier and left nothing reviewed. Now the review is always first, and the verifier runs only when a call is left.
- The per-repo monthly budget moves to week 15, where review settings live.

## Week 13 · Code review MVP

**Done when:** "the planted bug in PR #8 gets an inline comment on the right
line" and (moved up from week 14) "a changed function's broken caller in
another file is flagged". Both met, live in Docker, one model call each.

- **Triggers:** the `verdictqa-review` label, or a PR comment `@verdictqa review`. Bots never trigger it. Reviews have their own queue (`reviews`, `findings` tables), and the worker runs one when no QA job is waiting. A repo that is switched off is skipped.
- **`packages/review`** (pure, tested):
  - unified diff parsing, with every line numbered by its new-side line, so the model cites real lines;
  - a gate that drops lockfiles, build output, snapshots, minified, binary and deleted files before any call;
  - chunking (about 60k characters per call);
  - a Zod schema for the answer, with one retry on an invalid answer;
  - placing findings: inline only on lines inside the diff (GitHub rejects a whole review otherwise), the rest in the summary;
  - one review body.
- **Context without an index:** the reviewer runs `claude -p` in a shallow checkout of the head commit with **Read, Grep and Glob only** (new `tools`/`cwd` options in the engine). The token goes in a per-fetch header, never into git config. The checkout is removed afterwards.
- **Safety:** secrets masked in the diff; only schema fields are posted; model text cannot `@mention` anyone or forge the review marker.

### Verified

| Check                                                                                  | Result                                                                                                                                                              |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PR #8 labelled `verdictqa-review` (planted delete bug)                                 | **P0 inline on `apps/demo/app.js:120`**, the `if` block where the filter line was removed, with the fix. 1 call, Sonnet, 7.6 s, ~$0.018                             |
| PR #16 (test, do not merge): `UsageMeter` caps tokens, callers still pass a call count | **P0 naming `packages/engine/src/cli.ts:160` and `apps/api/src/worker/process-job.ts:101`**, found by searching the checkout, plus 2 real P1s. 1 call, 30 s, ~$0.07 |
| Tests                                                                                  | 28 new (review package, store, events, worker, checkout, engine tools); 258 in total pass                                                                           |

### Notes

- The comment trigger needs the GitHub App subscribed to **Issue comment** events. That's a one-time setting, not switched on yet, so only the label trigger was tested live.
- The first image build failed on a network reset during `npm ci`; a rebuild worked.
- The review uses the `repair` model (Sonnet) until week 15 adds review settings.

## Week 11 · Package it (QA-26), part 1: Docker and MCP

**Done when:** "going from a fresh machine to the first tested PR takes about
10 minutes." Not measured yet: that's the fresh install test (Session 5).
Packaging works: the whole flow ran in Docker on an empty volume.

- **Dockerfile:** two stages on the official Playwright image (`v1.65.1-noble`, browsers matching `@playwright/test`). The build stage runs `npm ci` (with build tools, because `better-sqlite3` has no prebuilt binary for the image's Node 26) and builds the dashboard. The run stage adds Claude Code and runs as `pwuser`. One image starts as `api`, `worker`, `web`, `smee` or `mcp` (`docker/entrypoint.sh`).
- **docker-compose.yml:** `api`, `worker` and `web`, plus `smee` behind a profile. One `data` volume holds SQLite, screenshots and the Claude Code login (`CLAUDE_CONFIG_DIR`). The worker waits for the API's health check, so migrations run first. `.env` is read at runtime; the GitHub App key and `qa.config.yaml` are mounted read-only, never copied into the image (`.dockerignore`).
- **Claude login:** `CLAUDE_CODE_OAUTH_TOKEN` from `claude setup-token` (subscription), `ANTHROPIC_API_KEY` (pay per use, wins when both are set), or a one-time `docker compose run --rm worker claude`.
- **Small code changes:** `HOST` (the API listened on 127.0.0.1 only) and `SMEE_TARGET` (smee forwarded to localhost).
- **MCP server:** `apps/api/src/mcp.ts` (stdio) with `list_runs`, `get_run` and `rerun`, registered in `.mcp.json`. It shares `run-views.ts` with the dashboard API, so both show runs the same way.

### Verified

| Check                                     | Result                                                                                                                                                 |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `docker compose --profile smee up -d`     | api healthy (migrations on an empty volume), worker, web and smee up                                                                                   |
| Dashboard in Docker                       | GitHub login, switched on `HuzaifaMehboob/VerdictQA`, `/api/*` proxied to the `api` container                                                          |
| Claude in the worker container            | Subscription token works; no API key set                                                                                                               |
| PR #8 relabelled, full flow in containers | Spec reused, **1 model call** (repair, Sonnet), AC4 `real_bug`, saved as run 1, comments on PR #8 and PD-2; the screenshot link opens (200, image/png) |
| MCP over stdio (SDK client, `.mcp.json`)  | 3 tools; `list_runs` found the 3 PD-2 runs, `get_run 4` returned AC4 with screenshot and test code, unknown run → error                                |

### Found along the way

- The worker could not create `/app/runs`: `/app` itself belonged to root. The app user now owns it.
- npm now skips install scripts unless they are allowed, so Claude Code is installed with `--allow-scripts=@anthropic-ai/claude-code`.
- The first smee container stayed connected but forwarded nothing; a restart fixed it. Worth a line in the troubleshooting notes if it happens again.
- The image is 5.3 GB (browsers, plus dev dependencies, because the apps run TypeScript through tsx). It can be slimmed later.

### Still to do this week

- Session 4: make the demo app and repo public (needs a go-ahead), and document the sample tickets.
- Session 5: fresh install on a clean machine or VPS, timed.

## Week 10 · Finish the dashboard (QA-23, QA-24, QA-25)

**Done when:** "someone else could manage repos, read results and change
settings without the terminal." Met: the Session 5 demo was done entirely in
the dashboard. Repo switched on, run opened, Repair model changed to
`claude-opus-5-5`, Re-run clicked. The worker logged
`claude repair PD-2 AC4 claude-opus-5-5`, and the result was saved as run 4
(3/4, real bug) with comments on PR #8 and PD-2.

- **Runs list (QA-23):** `GET /runs` is paginated (20 per page) and filtered by repo, ticket and result (passed, real bug, needs attention, running, crashed). Runs now store their pass count and outcome, and migration `0003` fills them in for older runs. The page keeps its filters in the URL, and running runs refresh every 5 s.
- **Run detail (QA-24):** `GET /runs/:id` returns the results with screenshot links, the generated test (cut from the spec saved with the run), usage per step, and links to the PR and Jira. The page shows ✓/✗/⚠ per criterion with the triage reason, the screenshots, and the test highlighted with `prism-react-renderer`. `POST /runs/:id/rerun` queues the same PR, commit and ticket, and is refused while the repo is off.
- **Settings (QA-25):** `repo_settings` holds one JSON row per repo, checked by `repoSettingsSchema` in `@qa/shared/settings`. That file is browser-safe, so the API and the form use the same schema. `GET`/`PUT`/`DELETE /repos/:owner/:name/settings` read, save and reset the settings. The worker uses a repo's saved settings and falls back to `qa.config.yaml`. `target.allowProduction` stays file-only.
- **Access:** `RepoAccess` (shared by the repos, runs and settings endpoints) limits everything to repos reachable through the App, caching the list for 60 s per session.

### Fixed along the way

- **Re-run of an older PR never found its preview:** the worker scanned only Vercel's latest 20 deployments. It now asks Vercel for the commit (`sha=`).
- **`.gitignore` matched the dashboard's runs pages:** `runs/` also matched `apps/web/src/app/(dashboard)/runs/`, so Tailwind and Prettier skipped those pages and git ignored the new detail page. It is now `/runs/`.
- **Empty POSTs were rejected:** the dashboard sent a JSON content type with no body (Re-run, and Log out since week 9). It now sends one only with a body.

### Not done

- A worker restarted mid-job leaves that job `running`. It was re-queued by hand this time.

## Week 9 · Start the dashboard (QA-21, QA-22)

**Done when:** "you log in with GitHub and switch on the demo repo from the
dashboard." Met: the API logged `HuzaifaMehboob logged in (1 installation(s))`,
and after switching on the Repos page, `HuzaifaMehboob/VerdictQA` is
`enabled: 1` in the database.

- **App shell:** Next.js 16 (App Router) in `apps/web` with Tailwind 4, shadcn/ui (button, switch, table, skeleton) and TanStack Query. It has a sidebar (Repos, Runs, Settings) and proxies `/api/*` to the NestJS API, so the cookie and the OAuth callback share one origin.
- **Login (QA-21):** Arctic with the GitHub App's OAuth, and a state cookie against CSRF. Access needs at least one installation of the App (`/user/installations`). The session is an httpOnly SameSite=Lax cookie; the database stores the token's SHA-256 and the GitHub token AES-256-GCM-encrypted.
- **Protected API:** `SessionGuard` on `/auth/me` and `/repos`. `/health`, `/webhooks/github`, `/artifacts` and the login routes stay public. 401 in the dashboard means a redirect to `/login`.
- **Repos (QA-22):** `GET /repos` lists repos from the user's installations with their switch, and `PATCH /repos/:owner/:name` switches one the user can reach. The page has a switch per repo (optimistic), an Install App button, and loading, empty and error states. The worker skips jobs for disabled repos. New repos start switched off.

### Notes

- Changing the `repos.enabled` column default makes drizzle-kit rebuild the table, which fails inside a migration transaction while `jobs` and `runs` reference it. So the default stays in the database and `upsertRepo` inserts new repos switched off.
- `shadcn add` installed an unrelated npm package named `cn` and imported from it. It was removed, and the components use `@/lib/utils`.
- Not done: trying it with a second GitHub account (Session 5).

## Week 8 · Make it safe (QA-18, QA-19, QA-20)

**Done when:** "a run on a production URL is refused unless smoke mode is on,
and screenshot links in PR comments open." Both met.

- **Artifacts (QA-18):** the worker writes runs to `data/artifacts/<runId>/`. `GET /artifacts/:runId/*` serves images only, from that run's folder (`../`, other runs, traces and JSON get a 404). PR comments link failure screenshots there.
- **Production guard and smoke mode (QA-19):** `target.productionUrls` is checked before every other allowance. `qa run --smoke` opens `smoke.pages` only (goto, wait, screenshot: no clicking, typing or submitting) and fails on HTTP ≥ 400, console errors or page errors.
- **Encryption (QA-20):** `ENCRYPTION_KEY` with AES-256-GCM (`v1:iv:tag:data`, tampering or a wrong key is detected). The `credentials` table and `CredentialStore` hold the Jira token encrypted, and the worker decrypts it only when posting to Jira.
- **Safe logs (QA-20):** a shared masker (secret env values, token patterns, private keys, Basic and Bearer headers, emails) wraps the CLI output, a Nest `MaskingLogger` and the worker log. Prompts are never logged, only step, model, time and cost.

### Verified

| Check                                                                  | Result                                                                                                                                                                                                                                             |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `qa run PD-1 --url https://verdictqa.vercel.app` (in `productionUrls`) | Refused: "it is a production URL (target.productionUrls) … Use smoke mode", exit 1                                                                                                                                                                 |
| `qa run --smoke --url https://verdictqa.vercel.app`                    | `✓ /  HTTP 200`, 1 passed, exit 0                                                                                                                                                                                                                  |
| Smoke with a missing page added                                        | `✗ /this-page-does-not-exist  HTTP 404` plus the console error, exit 1                                                                                                                                                                             |
| PR #8 through the worker (Jira token from **encrypted storage**)       | The PR comment links `[test-failed-1.png](http://localhost:3000/artifacts/…)`. **Opening it: HTTP 200, image/png**, showing the item still listed. The trace next to it: 404.                                                                      |
| Leak scan (each secret value from `.env`)                              | Tracked files, **all git history** and process logs: clean. `runs/` and `data/`: the bypass secret was in 20 `playwright.json` reports. Fixed (the runner masks reports) and the old ones cleaned. Clean after a new run on the protected preview. |

**Known and documented:** `trace.zip` files record the bypass header (found in
`trace.network`), and Playwright cannot redact it. They are local, never served
and never committed.

## Week 7 · Save results and report to Jira (QA-16, QA-17)

**Done when:** "the same run shows in the database and as a comment on the Jira
ticket." Met: run `20261129-091449-6f08` (PR #8, PD-2) is `runs` row 1 with 4
results and 5 artifacts, and the comment on PD-2 reads "QA run on PR #8: 3/4
criteria passed", with AC4 as a real bug.

- **Database (QA-17):** `packages/db` uses Drizzle with `better-sqlite3` and `drizzle-kit` migrations (`db:generate`, `db:migrate`). Tables: `repos`, `jobs` (moved from week 6, now linked to repos), `runs`, `results`, `artifacts`. Opening the database applies migrations, and a week 6 database is moved over automatically (its 3 jobs were kept).
- **Saving runs:** the worker creates a `runs` row when tests start. At the end it adds one `results` row per criterion (with the criterion's own text) and one `artifacts` row per screenshot or trace. A crash marks the run crashed.
- **Jira (QA-16):** `addJiraComment` in the engine, with ADF built by the worker: pass count, PR link, failing criteria with reasons, and the tested URL and commit. Errors are logged and the PR comment still goes out.
- **Real Jira at last:** the `PD` project now has PD-1 to PD-5 (created from `docs/jira-tickets.md`), so week 1's "Done when" (`qa ticket PD-1` from Jira) is finally met. The criteria from Jira hash the same as the saved specs, so runs from Jira reuse them with no AI calls. The worker now reads tickets from Jira (`QA_TICKETS_FILE` removed).

### Verified (PRs through the full flow)

| PR        | Case                                                      | Database                                                     | Jira                                                                     |
| --------- | --------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------ |
| #8 (PD-2) | Vercel preview, planted bug                               | run 1: 3/4 passed, AC4 `real_bug`, 5 artifacts, 1 model call | PD-2: "3/4 criteria passed" + AC4 real bug + PR link                     |
| #5 (PD-1) | No preview (Vercel CANCELED the empty commit), so staging | run 2: 4/4 passed, 4 artifacts, 0 calls                      | PD-1: "4/4 criteria passed"                                              |
| #9        | No Jira key                                               | job done, no run (correct)                                   | none (correct); the PR got "No Jira ticket found". PR closed afterwards. |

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
