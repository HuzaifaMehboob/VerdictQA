# Configuration

VerdictQA reads settings from three places (plus two files in the reviewed repo, below):

1. **`qa.config.yaml`**: models, limits, URLs and the Jira site. No secrets. Copy [`qa.config.example.yaml`](../qa.config.example.yaml).
2. **Environment variables** (`.env`): secrets and where things run. Copy [`.env.example`](../.env.example). Docker Compose reads `.env` too.
3. **Dashboard settings per repo**: override part of `qa.config.yaml` for one repo (see below).

In the reviewed repo, `.verdictqa/rules.md` holds team review rules and
`.verdictqa/config.yml` holds review path rules.

## `qa.config.yaml`

| Field                    | Default    | What it does                                                                                                                |
| ------------------------ | ---------- | --------------------------------------------------------------------------------------------------------------------------- |
| `models.parse`           | (required) | Model that turns a ticket into structured criteria and flags vague ones. A small model is enough (e.g. `claude-haiku-5-5`). |
| `models.plan`            | (required) | Model that writes one Playwright test per criterion. The costliest step; `claude-sonnet-5-5` is a good balance.             |
| `models.repair`          | (required) | Model that triages a failing test (real bug or broken test) and repairs broken tests.                                       |
| `models.summarize`       | (required) | Reserved for a written run report; not used yet (reports are built without a model call).                                   |
| `usage.maxPerRun`        | (required) | Most model calls one run may make. When reached, the run keeps its finished verdicts and reports "stopped early".           |
| `target.stagingUrl`      | none       | Tested when a PR has no Vercel preview.                                                                                     |
| `target.productionUrls`  | `[]`       | URLs (origin, optionally with a path) that never get a full test run, only smoke mode.                                      |
| `target.allowProduction` | `false`    | Allows full runs against production. Leave it off. Only this file can switch it on; the dashboard cannot.                   |
| `smoke.pages`            | `['/']`    | Paths smoke mode opens and checks (HTTP status, console and page errors). It never clicks, types or submits.                |
| `jira.baseUrl`           | (required) | Your Jira site, e.g. `https://your-site.atlassian.net`.                                                                     |
| `jira.email`             | (required) | The Atlassian account the API token belongs to.                                                                             |
| `review.enabled`         | `true`     | Code review for the repo. A review still needs the repo switched on and a trigger.                                          |
| `review.onPush`          | `true`     | Review new commits while the PR has the `verdictqa-review` label.                                                           |
| `review.maxLevel`        | `medium`   | Highest level a review may run at: `low`, `medium` or `high`.                                                               |
| `review.minLevel`        | `low`      | Lowest level a review may run at. It must not be above `maxLevel`.                                                          |
| `review.autoLevel`       | `true`     | Pick the level from the PR's size and risk. Off: use `maxLevel` when the PR asks for nothing.                               |
| `review.allowPrRequests` | `true`     | Let a PR ask for a level with a label or comment.                                                                           |
| `review.ignorePaths`     | `[]`       | Globs never reviewed, like .gitignore: `docs/**`, `*.sql`, `vendor/`.                                                       |
| `review.monthlyCalls`    | none       | Most review model calls per calendar month for the repo. An explicit request past it is told why; a push stays quiet.       |

`QA_CONFIG` points at another config file; otherwise the nearest
`qa.config.yaml` up from the current folder is used.

## Environment variables

### Jira and the app under test

| Variable                          | Needed by         | What it is                                                                                                                |
| --------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `JIRA_API_TOKEN`                  | CLI, worker       | Atlassian API token. In the worker, store it encrypted instead (`npm run credentials -w apps/api -- set JIRA_API_TOKEN`). |
| `VERCEL_AUTOMATION_BYPASS_SECRET` | CLI, worker       | Vercel's "Protection Bypass for Automation", for protected preview URLs.                                                  |
| `QA_TICKETS_FILE`                 | worker            | Read tickets from a Markdown file (like `docs/jira-tickets.md`) instead of Jira.                                          |
| `BASE_URL`                        | `playwright test` | URL for running generated specs with Playwright directly.                                                                 |
| `QA_TESTS_DIR`                    | `playwright test` | Folder of specs (default `tests/qa`).                                                                                     |
| `QA_CLAUDE_BIN`                   | CLI, worker       | Path to the Claude Code CLI (default `claude`).                                                                           |

### GitHub App and webhooks

| Variable                  | Needed by | What it is                                                                            |
| ------------------------- | --------- | ------------------------------------------------------------------------------------- |
| `GITHUB_WEBHOOK_SECRET`   | API       | The App's webhook secret; every delivery's signature is checked against it.           |
| `GITHUB_APP_ID`           | worker    | The App's id, for commenting on PRs and reading test files.                           |
| `GITHUB_PRIVATE_KEY_PATH` | worker    | Path to the App's `.pem` key. In Docker, the path on your machine; compose mounts it. |
| `SMEE_URL`                | smee      | smee.io channel that forwards webhooks when the API has no public URL.                |
| `SMEE_TARGET`             | smee      | Where smee forwards to (default `http://localhost:PORT/webhooks/github`).             |

### Previews

| Variable         | Needed by | What it is                                                                             |
| ---------------- | --------- | -------------------------------------------------------------------------------------- |
| `VERCEL_TOKEN`   | worker    | Finds each PR's preview deployment by commit. Without it, `target.stagingUrl` is used. |
| `VERCEL_PROJECT` | worker    | The Vercel project name (needed with `VERCEL_TOKEN`).                                  |
| `VERCEL_TEAM`    | worker    | The team slug, when the project belongs to a team.                                     |

### Dashboard and security

| Variable               | Needed by   | What it is                                                                                                                |
| ---------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------- |
| `ENCRYPTION_KEY`       | API, worker | 32 random bytes as 64 hex characters. Encrypts stored credentials and GitHub tokens (AES-256-GCM).                        |
| `GITHUB_CLIENT_ID`     | API         | The App's OAuth client id, for dashboard login.                                                                           |
| `GITHUB_CLIENT_SECRET` | API         | The App's OAuth client secret.                                                                                            |
| `GITHUB_APP_SLUG`      | API         | Enables the "Install App" button (`github.com/apps/<slug>`).                                                              |
| `WEB_URL`              | API         | Where the dashboard runs (default `http://localhost:3001`); the OAuth callback is `<WEB_URL>/api/auth/github/callback`.   |
| `API_URL`              | web (build) | Where the dashboard proxies `/api/*` (default `http://localhost:3000`; `http://api:3000` in Docker). Fixed at build time. |

### Running

| Variable           | Default                 | What it is                                                    |
| ------------------ | ----------------------- | ------------------------------------------------------------- |
| `PORT`             | `3000`                  | API port.                                                     |
| `HOST`             | `127.0.0.1`             | API listen address (`0.0.0.0` in Docker, set by compose).     |
| `PUBLIC_URL`       | `http://localhost:PORT` | Where the API is reachable, for screenshot links in comments. |
| `QA_DB_PATH`       | `data/qa.db`            | SQLite database.                                              |
| `QA_ARTIFACTS_DIR` | `data/artifacts`        | Run folders with screenshots.                                 |
| `WEB_PORT`         | `3001`                  | Dashboard port inside the Docker image.                       |

### Claude Code login (Docker)

Set one, or log in once with `docker compose run --rm worker claude`:

| Variable                  | What it is                                                                                                              |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `CLAUDE_CODE_OAUTH_TOKEN` | Subscription token from `claude setup-token` (Pro, Max, Team or Enterprise). Check Anthropic's terms for automated use. |
| `ANTHROPIC_API_KEY`       | Pay-per-use API key. Wins over the token when both are set.                                                             |

## Dashboard settings per repo

The Settings page saves, per repo: the four models, `usage.maxPerRun`,
`target.stagingUrl`, `target.productionUrls`, `smoke.pages` and every
`review.*` setting. The worker
uses them instead of `qa.config.yaml` for that repo; **Reset** goes back to
the file. `target.allowProduction` and `jira.*` always come from the file.

## Team review rules: `.verdictqa/rules.md`

A Markdown file in the reviewed repo, read from the PR's base commit, so changes to it in a PR apply after it merges. Both the
reviewer and the verifier apply it, so a rule can ask for findings the
reviewer would otherwise leave out (conventions included). Changing the rules
makes every file count as changed, so the next review covers the whole PR
again. The first 8,000 characters are used. Example:

```markdown
- Every `parseInt` call without an explicit radix is a P1: always pass 10.
- Database access goes through `src/db/`; a raw query anywhere else is a P1.
```

## Review levels and path rules: `.verdictqa/config.yml`

A YAML file in the reviewed repo that tells VerdictQA which paths need a
careful review. It is read from the PR's **base** branch, so a PR cannot
change the rules that review it. A broken file is reported in the review and
ignored.

```yaml
review:
  paths:
    - match: ['src/auth/**', 'src/payments/**', 'db/migrations/**']
      level: high
      enforce: true
    - match: ['src/api/**']
      level: medium
    - match: ['docs/**', '**/*.md', '**/*.test.ts']
      level: low
```

- `match`: globs for the changed files. `level`: `low`, `medium` or `high`.
- When several rules match, the highest level wins.
- A rule alone only raises the automatic score. A PR that asks for a lower
  level (label, description or comment) can still go lower.
- `enforce: true` sets a floor: a matching PR is never reviewed below the
  rule's level, whatever it asks for. The repo minimum level sets a floor too.
- The repo maximum level always wins, even over an enforced rule.
