# QA testing and the `qa` CLI

The worker runs the same flow as the `qa` CLI. Use the CLI to try VerdictQA on
your own machine before wiring up the GitHub App.

## Set up

Needs Node.js 22.12 or newer.

```sh
npm install
cp qa.config.example.yaml qa.config.yaml   # then fill in jira.baseUrl and jira.email
cp .env.example .env                       # then paste your JIRA_API_TOKEN
npx playwright install chromium            # once
```

Create the Jira API token at Atlassian account settings → Security → API tokens
(<https://id.atlassian.com/manage-profile/security/api-tokens>). Both
`qa.config.yaml` and `.env` are git-ignored.

## Read a ticket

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

## Generate Playwright tests with AI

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
- **Don't edit generated tests by hand.** Improve the prompts in `packages/engine/src/plan.ts` and regenerate. [prompt-notes.md](prompt-notes.md) records each change.

## Run the tests: `qa run`

```sh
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

### Protected Vercel previews

Vercel puts a login (Deployment Protection) in front of preview URLs. To let
tests through:

1. In Vercel → **Settings → Deployment Protection → Protection Bypass for Automation**, create a secret.
2. Put it in `.env` as `VERCEL_AUTOMATION_BYPASS_SECRET=...`.

`qa` and `playwright.config.ts` then send it as Vercel's
`x-vercel-protection-bypass` header on every request. Before generating or
running, `qa` checks whether the login is still in front of the URL and stops
with a clear message if it is, instead of failing every test against the login
page.

Playwright traces record request headers, so **no traces are kept while the
bypass secret is set**. Failures still get screenshots and the error.

### Production: refused, except smoke mode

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

## Demo app

`apps/demo` is a single static page: list items, add, tick off, and delete with
a confirmation dialog. Data stays in `localStorage`, so nothing real is stored.
Every element has a `data-testid`.

- Local: `npm run dev -w apps/demo`, then open <http://localhost:5173>
- Vercel: import the GitHub repo, set **Root Directory** to `apps/demo` and
  **Framework Preset** to _Other_, and leave the build command empty. Every PR
  then gets a preview URL. Put that URL in `target.stagingUrl`.

The tickets that describe it are in [jira-tickets.md](jira-tickets.md).
