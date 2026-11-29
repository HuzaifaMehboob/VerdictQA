# Architecture

VerdictQA turns a Jira ticket's acceptance criteria into Playwright tests,
runs them against a PR's preview deployment, decides whether each failure is a
real bug or a broken test, and reports back on the PR and the ticket.

## The flow

```mermaid
flowchart LR
  PR["PR labelled ready-for-qa"] -->|webhook| API
  API -->|job| DB[(SQLite)]
  DB --> Worker
  Worker -->|ticket| Jira
  Worker -->|preview URL| Vercel
  Worker -->|tests/qa at the PR's commit| GitHub
  Worker --> Engine
  Engine -->|parse, plan, triage| Claude["Claude Code (claude -p)"]
  Engine -->|run| Playwright
  Worker -->|results| DB
  Worker -->|comment| GitHub
  Worker -->|comment| Jira
  Dashboard --> API
```

1. **Webhook.** A PR is labelled `ready-for-qa`. GitHub sends a signed webhook to the API, which finds the Jira key (branch name first, then title) and queues a job. Repos are off until someone switches them on in the dashboard.
2. **Worker.** Takes one job at a time (up to 3 attempts). It finds the PR's Vercel preview by commit (or uses the staging URL), refuses production URLs, downloads the repo's `tests/qa` at that commit, and reads the ticket from Jira.
3. **Engine.** If a saved test exists and the criteria's hash is unchanged, it is reused with no AI call. Otherwise: **parse** (criteria, vague ones flagged) and **plan** (one test per criterion, tagged `[KEY#ACn]`). Playwright runs the spec with the JSON reporter, and each result maps back to its criterion through the tag.
4. **Triage.** For each failure, the repair model looks at the error, the test and the screenshot, and decides `real_bug` or `broken_test`. Broken tests get one repair and a rerun. A cap on model calls per run stops runaway cost.
5. **Report.** Results, screenshots and usage go to the database; a comment goes on the PR (✓ / ✗ / ⚠ per criterion, screenshot links) and on the Jira ticket.

## Repository layout

| Path                                          | What it is                                                                                             |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `packages/engine`                             | The test engine and the `qa` CLI: Jira, parse, plan, run, triage, repair, usage metering               |
| `packages/shared`                             | Config schema (Zod), config loader, settings schema shared with the dashboard, encryption, log masking |
| `packages/db`                                 | Drizzle + SQLite: schema, migrations, stores for jobs, runs, reviews, sessions, credentials, settings  |
| `packages/review`                             | Code review: diff parsing, file gate, chunking, findings schema, prompt, review formatting             |
| `apps/api`                                    | NestJS on Fastify: webhooks, dashboard API, artifacts; also the worker, smee forwarder and MCP server  |
| `apps/web`                                    | Next.js dashboard: login, repos, runs, run detail, settings                                            |
| `apps/demo`                                   | Small static app the agent tests, deployed on Vercel, with a planted-bug branch                        |
| `docker/`, `Dockerfile`, `docker-compose.yml` | One image for every service, compose for running them together                                         |

npm workspaces; TypeScript runs from source through tsx (only the dashboard is built).

## Processes

| Process | Entry                    | Job                                                                                   |
| ------- | ------------------------ | ------------------------------------------------------------------------------------- |
| api     | `apps/api/src/main.ts`   | Webhooks, dashboard API (session-guarded), screenshots. Applies migrations on start.  |
| worker  | `apps/api/src/worker.ts` | Runs QA jobs (preview, tests, triage, comments), then code reviews when no job waits. |
| web     | `apps/web`               | Dashboard; proxies `/api/*` to the API so the cookie stays same-origin.               |
| smee    | `apps/api/src/smee.ts`   | Forwards webhooks from smee.io when the API has no public URL.                        |
| mcp     | `apps/api/src/mcp.ts`    | MCP server over stdio (`list_runs`, `get_run`, `rerun`), local only.                  |

API and worker share the SQLite file; the jobs table is the queue.

## Data

| Table           | Holds                                                                                    |
| --------------- | ---------------------------------------------------------------------------------------- |
| `repos`         | Repos seen through the App, with their on/off switch                                     |
| `jobs`          | Queued and finished jobs (PR, commit, ticket, attempts)                                  |
| `runs`          | One per tested job: status, outcome, pass count, usage (total and per step), spec source |
| `results`       | One per criterion: status, verdict, reason, repaired, duration                           |
| `artifacts`     | Screenshots and traces per result                                                        |
| `repo_settings` | Dashboard settings per repo                                                              |
| `reviews`       | Code review queue: PR, trigger, status, reviewed commit, summary, usage                  |
| `findings`      | One per review finding: file, line, severity, title, body, inline or in the summary      |
| `sessions`      | Dashboard sessions (token hash, encrypted GitHub token)                                  |
| `credentials`   | Encrypted secrets such as the Jira token                                                 |

Run folders (screenshots, `results.json`, the Playwright report) live in
`data/artifacts/<runId>/`, which is the Docker volume.

## Code review

A PR labelled `verdictqa-review`, or commented `@verdictqa review`, queues a
review (its own queue, next to QA jobs). The worker reads the PR's diff from
GitHub, masks secrets, drops files not worth a model call (lockfiles, build
output, snapshots, binaries, deleted files), checks out the head commit
shallowly, and asks Claude, which can read that checkout with **Read, Grep and
Glob only**, to report real defects as JSON. Findings on a line of the diff
become inline comments; the rest go in the summary. Everything is posted as
**one** GitHub review.

## Safety

- **Production:** listed `productionUrls` get smoke mode only (open, wait, screenshot). Only `qa.config.yaml` can allow more.
- **Secrets:** AES-256-GCM for stored credentials and GitHub tokens; secrets are masked in every log and in kept Playwright reports. `/artifacts` serves images only, from the run's own folder.
- **Access:** the dashboard uses GitHub login through the App, and every endpoint shows only repos the user reaches through the App's installations. The session cookie is httpOnly and SameSite=Lax; the database stores only its hash.
- **Known:** Playwright traces (`trace.zip`, kept for failures) record request headers, including the Vercel bypass secret. They are never served or committed.
