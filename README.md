# VerdictQA

**Tests every PR against its Jira ticket's acceptance criteria, before a human QA has to.**

<!-- Demo GIF (to record): label a PR → the agent tests the preview → the results comment. Save it as docs/demo.gif and add:
![Label a PR ready-for-qa; VerdictQA tests its preview and comments with the result per criterion](docs/demo.gif) -->

Label a pull request `ready-for-qa`. VerdictQA reads the linked Jira ticket,
writes a Playwright test for each acceptance criterion, runs them against the
PR's preview deployment, decides whether each failure is a **real bug** or a
**broken test** (and repairs broken tests), then comments on the PR and the
ticket with ✓ / ✗ / ⚠ per criterion and screenshots.

## How it works

```mermaid
flowchart LR
  A["PR labelled<br/>ready-for-qa"] --> B["Jira ticket<br/>acceptance criteria"]
  B --> C["Playwright tests<br/>(reused when criteria are unchanged)"]
  C --> D["Run on the PR's<br/>preview deployment"]
  D --> E["Triage failures:<br/>real bug or broken test"]
  E --> F["Comment on<br/>the PR and Jira"]
```

- **Cheap on repeat:** a test is written once per ticket and reused while its criteria stay the same, so re-testing a PR whose tests pass needs no model call.
- **Safe:** production URLs only get a read-only smoke check; secrets are encrypted and masked in logs.
- **Dashboard:** switch repos on, read every run with screenshots and test code, re-run, and change models and limits per repo.

More: [architecture](docs/architecture.md) · [configuration](docs/configuration.md) · [contributing](CONTRIBUTING.md).

## Quick start (Docker)

One image runs the API, the worker and the dashboard. Needs Docker with
Compose, a [GitHub App](#setting-up-the-github-app) and a Jira API token.

```sh
git clone https://github.com/HuzaifaMehboob/VerdictQA.git && cd VerdictQA
cp qa.config.example.yaml qa.config.yaml   # Jira site, staging and production URLs
cp .env.example .env                       # GitHub App, Jira token, ENCRYPTION_KEY, Claude login
docker compose up -d --build               # dashboard on http://localhost:3001
```

- **Disk:** the image is about 5 GB and builds add cache. On Windows, keep Docker's disk off a small system drive (Docker Desktop → Settings → Resources → Advanced → Disk image location), and clear old build cache now and then with `docker builder prune`.
- **Services:** `api` (webhooks and the dashboard API on :3000), `worker` (runs the tests in Chromium) and `web` (dashboard on :3001). They share one volume, `data`, which holds the SQLite database, screenshots and the Claude Code login. The API applies database migrations when it starts, and the worker waits for it.
- **`.env`:** `GITHUB_PRIVATE_KEY_PATH` is the `.pem` file on your machine; compose mounts it into the worker. `qa.config.yaml` is mounted read-only.
- **Claude Code login** (the worker calls `claude -p`). Choose one:
  - `ANTHROPIC_API_KEY` in `.env`: pay per use, the simplest choice for a team;
  - `CLAUDE_CODE_OAUTH_TOKEN` in `.env`, created with `claude setup-token` on a machine with a browser (needs a Pro, Max, Team or Enterprise plan; check Anthropic's terms for automated use). The API key wins when both are set;
  - log in once inside the container: `docker compose run --rm worker claude`. The login is kept on the `data` volume.
- **Webhooks without a public URL:** `docker compose --profile smee up -d` also starts the smee.io forwarder (`SMEE_URL` in `.env`).
- **Store the Jira token encrypted:** `docker compose exec api npm run credentials -w apps/api -- set JIRA_API_TOKEN`, then remove it from `.env`.
- **Logs:** `docker compose logs -f worker`.

## Develop locally

Needs Node.js 22.12 or newer.

```sh
npm install
cp qa.config.example.yaml qa.config.yaml   # then fill in jira.baseUrl and jira.email
cp .env.example .env                       # then paste your JIRA_API_TOKEN
```

Create the API token at Atlassian account settings → Security → API tokens
(<https://id.atlassian.com/manage-profile/security/api-tokens>). Both
`qa.config.yaml` and `.env` are git-ignored.

## MCP server (use VerdictQA from Claude Code)

`apps/api/src/mcp.ts` is a small MCP server over stdio with four tools:
`list_runs` (filter by repo, ticket and result), `get_run` (verdicts, reasons,
screenshots, the generated test and usage), `rerun`, and `list_findings` (code
review findings for a repo or PR, to fix them from Claude Code). This repo's
[`.mcp.json`](.mcp.json) registers it, so Claude Code offers it when opened
here. Ask, for example, "why did the last PD-2 run fail?".

- **Docker:** point your MCP client at `docker compose exec -T api verdictqa mcp`.
- **Access:** it reads the database directly, with the same access as whoever runs it on that machine (every repo, no GitHub login). Keep it local; never expose it over a network.

## Code review (beta)

Label a PR `verdictqa-review`, or comment `@verdictqa review` on it, and
VerdictQA posts one GitHub review: a summary with a 0–5 merge confidence, plus
inline comments on the changed lines (P0 must fix, P1 should fix, P2 worth a
look), with one-click suggestions where the fix fits on the line. While the
label is on, each push is reviewed again, but only the files that changed.

- **Context beyond the diff:** the reviewer reads the PR's checkout with read-only tools (Read, Grep, Glob), so it can catch a change that breaks a caller in another file. It never runs code or changes files.
- **Few, right comments:** a second, cheaper call (the `parse` model, Haiku) checks every finding against the code and drops what it can't confirm. At the default Medium level only P0 and P1 go inline, at most 10; the rest are listed in the summary. A finding already posted on the PR is never repeated.
- **Cost:** lockfiles, build output, snapshots, binaries and deleted files are skipped before any model call, and so are files unchanged since the PR's last review. Re-reviewing an unchanged PR makes no call, and a push that changed nothing new posts nothing. At the default Medium level a review is usually one Sonnet call (the `repair` model) plus one Haiku check, within `usage.maxPerRun`.
- **Safety:** secrets are masked in the diff, the answer is checked against a schema before anything is posted, and model text cannot @mention anyone. Bots never trigger a review.
- **One comment and a check:** the QA results and a code review summary (counts, merge confidence, which Jira acceptance criteria the diff touches) share **one** PR comment, each part updated on its own. An advisory **VerdictQA review** Check Run is added when the GitHub App has the **Checks: Read & write** permission (it never fails a merge by itself).
- **Learns from 👍/👎:** react to an inline comment. Reactions are read before each review of the repo. A kind of finding (e.g. `missing-await`) is turned off for the repo, also under another label, once it has at least 3 👎 from at least 2 people in the last 90 days and more 👎 than 👍. P0 findings are always reported, and the review names the kinds that are off. When a PR closes, VerdictQA records which findings were addressed (their file changed later in the PR).
- **Team rules and settings:** put rules in `.verdictqa/rules.md` in the repo (both the reviewer and the verifier apply them). Per repo, the dashboard sets review levels (maximum, minimum, auto), ignore paths, reviews on push and a monthly call budget ([configuration](docs/configuration.md)). The **Reviews** page lists every review with its findings.
- **Setup:** the repo must be switched on in the dashboard. Create the label with `gh label create verdictqa-review`. For the comment trigger, subscribe the GitHub App to **Issue comment** events (App settings → Permissions & events).

### Review levels

Every review runs at one of three levels:

| Level  | Reviewer + verifier | Inline comments | Max inline | Max model calls |
| ------ | ------------------- | --------------- | ---------- | --------------- |
| Low    | Haiku + Haiku       | P0              | 3          | 2               |
| Medium | Sonnet + Haiku      | P0, P1          | 10         | 10              |
| High   | Sonnet + Sonnet     | P0, P1, P2      | 50         | 25              |

Calls are also capped by `usage.maxPerRun` and the monthly budget. Ask for a
level in one of three ways:

- a label: `verdictqa:high`
- a line in the PR description: `VerdictQA: high`
- a comment: `@verdictqa review high` (for that one review)

With no request, VerdictQA scores the change: docs, tests and styles only
means Low, code means Medium, and a path matching a high rule in
`.verdictqa/config.yml` means High. The repo maximum always wins, and a
repo minimum or an enforced path rule sets a floor
([configuration](docs/configuration.md#review-levels-and-path-rules-verdictqaconfigyml)).

## Use

```sh
npm run qa -- ticket PD-1          # title + acceptance criteria
npm run qa -- ticket PD-1 --json   # same, as JSON
npx --no-install qa ticket PD-1    # the linked bin, after npm install
```

> Always pass `--no-install` to `npx qa`. An unrelated public npm package is
> also named `qa`, so a plain `npx qa` downloads and runs it whenever the local
> bin is not linked.

```text
PD-1: Add item
Story · To Do
https://your-site.atlassian.net/browse/PD-1

Acceptance criteria (4):
  1. Given I type a name and press Add, the item appears at the top of the list
  ...
```

The CLI finds the nearest `qa.config.yaml` from the current folder upward
(override with `--config <path>` or `QA_CONFIG`). It loads `.env` from the
current folder and from the folder that holds the config file. Variables that
are already set take precedence.

### How criteria are found

1. Lines under an **Acceptance criteria** heading or an `Acceptance criteria:` / `AC:` label line, up to the next heading. The list items in that section are used, or every line if it has no list.
2. If there is no such section, every top-level bullet in the description.
3. If there are no bullets, `Given … / When … / Then …` lines.

Nested bullets are folded into their parent criterion.

### Generate Playwright tests with AI

Claude is called through the Claude Code CLI in headless mode (`claude -p`),
using the account it is logged in to. It runs with no tools, no MCP servers,
no settings and its own system prompt, so it only generates text. Each call
logs the model, the time it took and the list-price cost.

```sh
npm run qa -- parse PD-1                    # criteria as JSON (models.parse); flags vague ones
npm run qa -- generate PD-1 PD-2            # writes tests/qa/PD-1.spec.ts, ... (models.plan)
npm run qa -- generate --all --tickets docs/jira-tickets.md   # every ticket in a Markdown file
```

- `--tickets <file.md>` reads tickets from Markdown (`## PD-1 · Title` sections) instead of Jira. It works with `ticket`, `parse` and `generate`.
- `--base-url <url>` sets the app the tests are written for. It defaults to `target.stagingUrl`, then `http://localhost:5173`. The generator fetches that page once and puts its HTML in the prompt, so have the app running while you generate.
- Vague criteria (no observable result) get no test. They show up as `test.fixme` with the reason.
- **Don't edit generated tests by hand.** Improve the prompts in `packages/engine/src/plan.ts` and regenerate. [docs/prompt-notes.md](docs/prompt-notes.md) records each change.

### Run the tests: `qa run`

```sh
npx playwright install chromium                                         # once
npm run qa -- run --ticket PD-1 --url https://my-preview.vercel.app     # one ticket against a preview
npm run qa -- run PD-1 PD-2 --tickets docs/jira-tickets.md              # keys can be positional too
npm run qa -- run --all --tickets docs/jira-tickets.md                  # every ticket in the file
npm run qa -- run PD-1 --regenerate                                     # force new tests
```

For each ticket, `qa run`:

1. **Reuses or regenerates the spec.** `tests/qa/<KEY>.meta.json` holds a SHA-256 of the ticket's criteria. If it still matches, the saved spec is reused with **no AI call**. If the criteria changed, or `--regenerate` is set, the spec is generated again (have the app running, since generation reads its page).
2. **Runs Playwright** with the JSON reporter against the URL. Each test title starts with `[PD-1#AC2]`, so results map back to criteria.
3. **Triages each failure** with `models.repair`. The model gets the criterion, the test, Playwright's error and element snapshot, and the failure screenshot as an image, and answers `real_bug` or `broken_test`.
   - **Real bug:** reported as is.
   - **Broken test:** the model's fixed test replaces it and that criterion is rerun **once**. If it passes, the fix is saved in the spec. If not, the original test is put back and the criterion is reported as "test could not be repaired".
4. **Saves `runs/<runId>/`**:
   - `results.json`: per criterion, `status`, `durationMs`, `error`, `screenshots`, `trace` and `triage`.
   - `usage.json`: model calls, tokens and list-price cost, in total and per step.
   - The raw `playwright.json`, `artifacts/`, and `repairs/` for reruns.
5. **Prints one line per criterion:** ✓ pass, ✗ real bug, or ⚠ vague or unrepaired. Then the totals and the usage. **The exit code is 1 when a real bug is found** (or the run could not test or finish), so CI can use it.

**Usage cap:** every Claude call counts against `usage.maxPerRun`, the most
model calls one run may make. When it is reached, the run stops making calls,
keeps the verdicts it already has, marks the rest "could not triage", and
says why under "Stopped early".

`qa run` only runs against localhost, `target.stagingUrl` or a `*.vercel.app`
preview. Generated tests create and delete data, so any other URL needs
`target.allowProduction: true`.

#### Protected Vercel previews

Vercel puts a login (Deployment Protection) in front of preview URLs. To let
tests through:

1. In Vercel → **Settings → Deployment Protection → Protection Bypass for Automation**, create a secret.
2. Put it in `.env` as `VERCEL_AUTOMATION_BYPASS_SECRET=...`.

`qa` and `playwright.config.ts` then send it as Vercel's
`x-vercel-protection-bypass` header on every request. Before generating or
running, `qa` checks whether the login is still in front of the URL and stops
with a clear message if it is, instead of failing every test against the login
page.

Playwright traces record request headers, so traces in `runs/` (git-ignored)
can contain the secret. Don't share them publicly.

#### Production: refused, except smoke mode

URLs in `target.productionUrls` never get the full test run, because generated
tests create and delete data. The check comes before the localhost, staging and
`*.vercel.app` allowances. Only `target.allowProduction: true` turns it off.

```sh
npm run qa -- run --smoke --url https://your-app.example.com
```

**Smoke mode** opens each page in `smoke.pages` (default `/`), checks it loads
(HTTP status below 400) without console or page errors, and takes a screenshot.
It never clicks, types or submits, so it's allowed on production. The exit code
is 1 if a page fails.

Plain Playwright works too: `npm run test:e2e` starts the local demo app on
:5173 and runs `tests/qa`, and `BASE_URL=https://... npx playwright test` runs
against another URL. In PowerShell, use `$env:BASE_URL="https://..."`.

## GitHub App and webhooks (`apps/api`)

Label a PR `ready-for-qa` and a results comment appears on it. The API
receives the GitHub App's webhook, finds the Jira key in the branch name (then
the PR title), and adds a job to a SQLite table. New commits on a labelled PR
add a job too. The worker takes jobs one at a time:

1. **Test URL:** the Vercel preview of the PR's commit, found through Vercel's API and waited for while it builds. If there is none, `target.stagingUrl`. If neither, it skips. Production is refused unless `target.allowProduction` is set. Vercel creates no GitHub deployments for this repo, so `deployment_status` events are not used.
2. **Tests:** `tests/qa/` at the PR's commit, through the GitHub contents API, into `runs/jobs/<id>/`.
3. **Run:** the same flow as `qa run`: reuse or write tests, run, triage, repair, usage cap.
4. **Comment:** one comment per PR with ✓ / ✗ / ⚠, triage reasons, failure screenshot paths and usage. A new run updates it. A PR without a Jira key, or without a test URL, gets a short comment saying why.

A crashed job is retried up to 2 more times, then marked failed, with a comment.

Every run is **saved in the database**: a `runs` row (PR, ticket, commit, URL,
status, usage, start and finish times), one `results` row per criterion
(criterion text, status, verdict, reason) and one `artifacts` row per
screenshot or trace. After the PR comment, the worker posts a **summary on the
Jira ticket**: "QA run on PR #12: 3/4 criteria passed", the failing criteria
and a link to the PR. Jira errors are logged and never stop the PR comment.

```sh
npm run dev -w apps/api      # API on http://localhost:3000 (GET /health, POST /webhooks/github)
npm run smee -w apps/api     # forwards GitHub's webhooks from smee.io to localhost
npm run worker -w apps/api   # runs queued jobs
```

- **Signature:** every webhook's `X-Hub-Signature-256` is checked against the raw body with the App's webhook secret. Anything unsigned or changed gets a 401.
- **No Jira key** in the branch or title: the API logs a warning. Week 6 will turn that into a "No Jira ticket found" comment.
- **Settings** go in `.env` (see `.env.example`): `GITHUB_WEBHOOK_SECRET` (the same value as in the App) and `SMEE_URL`. Without `SMEE_URL`, `npm run smee` creates a channel and prints it. The worker needs `GITHUB_APP_ID` and `GITHUB_PRIVATE_KEY_PATH`. For previews it needs `VERCEL_TOKEN` and `VERCEL_PROJECT` (optionally `VERCEL_TEAM`). `QA_TICKETS_FILE` reads tickets from Markdown instead of Jira, and `QA_DB_PATH` moves the database (default `data/qa.db`, git-ignored). Keep the App's `.pem` key outside the repo (`*.pem` is git-ignored anyway).
- **NestJS runs under tsx**, like the engine. esbuild emits no decorator metadata, so constructor dependencies are named with `@Inject(...)`.

### Setting up the GitHub App

1. GitHub → Settings → Developer settings → GitHub Apps → **New GitHub App**.
2. Webhook URL: your smee.io channel. Webhook secret: the value of `GITHUB_WEBHOOK_SECRET`.
3. Repository permissions: Pull requests _read and write_; Contents and Deployments _read-only_. Subscribe to **Pull request** and **Deployment status**.
4. Create it, generate a private key (keep it outside the repo), and **install it on the repo only** (_Only select repositories_).
5. Create the label: `gh label create ready-for-qa`.

## Dashboard (`apps/web`)

Log in with GitHub, switch repos on or off, read runs and change settings per repo.

```sh
npm run dev -w apps/api   # API on :3000
npm run dev -w apps/web   # dashboard on http://localhost:3001 (proxies /api/* to the API)
```

- **Login:** uses the GitHub App's OAuth flow (Arctic). Only users with access to an installation of the App get a session. Setup: add `<WEB_URL>/api/auth/github/callback` as the App's **Redirect URI**, generate a **client secret** (App → Credentials → Client secrets), and set `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` and `ENCRYPTION_KEY` in `.env`. `GITHUB_APP_SLUG` enables the "Install App" button.
- **Sessions:** an httpOnly, SameSite=Lax cookie holding a random token. The database stores only its SHA-256 hash, plus the user's GitHub token encrypted. When GitHub stops accepting the token, the session ends.
- **Protected API:** every dashboard route needs a session. `/health`, `/webhooks/github`, `/artifacts` and the login routes are public. Any 401 sends the dashboard to `/login`.
- **Repos:** the page lists every repo the logged-in user can reach through the App, with a switch. **Repos start switched off** (from week 9 on), and the worker skips jobs for repos that are off.
- **Runs:** `/runs` lists runs newest first (result, ticket, repo, PR, pass count such as 3/4, cost, date), filtered by repo, ticket and result, 20 per page. The filters live in the URL. A row opens `/runs/<id>`: ✓ passed, ✗ real bug, ⚠ needs attention per criterion, with the triage reason, screenshots, the generated test (syntax-highlighted), usage per step, and links to the PR and the Jira ticket. **Re-run** queues the same PR, commit and ticket again (refused while the repo is switched off).
- **Settings:** `/settings` edits, per repo, the model for each step, the usage cap (model calls per run), the staging URL, the production URLs and the smoke pages. The form and the API check them with the same Zod schema (`@qa/shared/settings`). The worker uses a repo's saved settings and falls back to `qa.config.yaml`; **Reset** goes back to the file. Testing production (`target.allowProduction`) can only be allowed in `qa.config.yaml`.
- **Access:** every repo, run and settings endpoint only shows repos the user can reach through the App's installations; others are 404.

## Safety: screenshots, secrets and logs

- **Screenshots:** the worker writes each run to `data/artifacts/<runId>/` (`QA_ARTIFACTS_DIR`), which becomes the Docker volume later. `GET /artifacts/:runId/<file>` serves **images only**, from that run's own folder; `../`, other runs, traces and JSON get a 404. PR comments link failure screenshots to `PUBLIC_URL` (default `http://localhost:3000`, so the links open where the API runs).
- **Encrypted credentials:** with `ENCRYPTION_KEY` (32 random bytes, hex) set, credentials are stored AES-256-GCM-encrypted in the `credentials` table and decrypted only when used. Store the Jira token with `npm run credentials -w apps/api -- set JIRA_API_TOKEN` (it reads the value from `.env`, never from the command line), then remove it from `.env`. `list` shows names only. No API route returns a secret.
- **Masked logs:** the CLI, the API (a masking Nest logger) and the worker mask the values of secret variables, token-shaped strings (Atlassian, GitHub, Anthropic, private keys, Bearer and Basic headers) and email addresses.
- **Run reports:** Playwright copies its config, including the Vercel bypass header, into `playwright.json`. The runner masks that before the report is kept.
- **Traces** (`trace.zip`, kept for failures) record request headers, including the bypass secret, and Playwright cannot redact them. They are never served and never committed (`data/` and `runs/` are git-ignored), but treat them as secret and don't share them.

## Database (`packages/db`)

Drizzle ORM on SQLite (`better-sqlite3`), in `data/qa.db` by default
(`QA_DB_PATH` changes it). Tables: `repos`, `jobs`, `runs`, `results`,
`artifacts`, `credentials`, `sessions`, `repo_settings`.

```sh
npm run db:generate -w packages/db   # write a migration after changing src/schema.ts
npm run db:migrate -w packages/db    # apply pending migrations
```

Opening the database (API, worker) applies pending migrations too. A database
from week 6, with its plain `jobs` table, is moved into the new schema
automatically the first time.

## Scripts

| Command                      | What it does                                 |
| ---------------------------- | -------------------------------------------- |
| `npm test`                   | Vitest in every package                      |
| `npm run lint`               | ESLint (flat config, typescript-eslint)      |
| `npm run format`             | Prettier write (`format:check` to verify)    |
| `npm run typecheck`          | `tsc --noEmit` in every package              |
| `npm run check`              | All of the above, the same steps as CI       |
| `npm run <script> -w <path>` | Run one package's script, e.g. `-w apps/api` |

CI (`.github/workflows/ci.yml`) runs `npm ci`, lint, the format check,
typecheck and the tests on Node 22 and 24 for every push and pull request.

## Demo app

`apps/demo` is a single static page: list items, add, tick off, and delete with
a confirmation dialog. Data stays in `localStorage`, so nothing real is stored.
Every element has a `data-testid`.

- Local: `npm run dev -w apps/demo`, then open <http://localhost:5173>
- Vercel: import the GitHub repo, set **Root Directory** to `apps/demo` and
  **Framework Preset** to _Other_, and leave the build command empty. Every PR
  then gets a preview URL. Put that URL in `target.stagingUrl`.

The tickets that describe it are in [`docs/jira-tickets.md`](docs/jira-tickets.md).

## License

[MIT](LICENSE)
