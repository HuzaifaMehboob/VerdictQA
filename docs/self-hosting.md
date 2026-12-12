# Self-hosting VerdictQA

Everything you need to run VerdictQA for your own repos: Docker, the GitHub
App, webhooks, dashboard login, the MCP server and how secrets are handled.
Configuration options are in [configuration.md](configuration.md).

## Docker

One image runs the API, the worker and the dashboard.

```sh
git clone https://github.com/HuzaifaMehboob/VerdictQA.git && cd VerdictQA
cp qa.config.example.yaml qa.config.yaml   # Jira site, staging and production URLs
cp .env.example .env                       # GitHub App, Jira token, ENCRYPTION_KEY, Claude login
docker compose up -d --build               # dashboard on http://localhost:3001
```

- **Services:** `api` (webhooks and the dashboard API on :3000), `worker` (runs reviews and tests in Chromium) and `web` (dashboard on :3001). They share one volume, `data`, which holds the SQLite database, screenshots and the Claude Code login. The API applies database migrations when it starts, and the worker waits for it.
- **Disk:** the image is about 5 GB and builds add cache. On Windows, keep Docker's disk off a small system drive (Docker Desktop → Settings → Resources → Advanced → Disk image location), and clear old build cache now and then with `docker builder prune`.
- **`.env`:** `GITHUB_PRIVATE_KEY_PATH` is the `.pem` file on your machine; compose mounts it into the worker. `qa.config.yaml` is mounted read-only.
- **Ports:** the API and dashboard listen on `127.0.0.1` only, so other machines on your network can't reach them. For a public URL, put a reverse proxy (Caddy, nginx) in front of `localhost:3000` and `localhost:3001`.
- **Webhooks without a public URL:** `docker compose --profile smee up -d` also starts the smee.io forwarder (`SMEE_URL` in `.env`).
- **Logs:** `docker compose logs -f worker`.
- **Restarts:** work the worker was doing when it stopped is retried when it starts again (up to 3 tries in total).

### Claude access

The worker calls Claude Code headless (`claude -p`). Choose one:

- `ANTHROPIC_API_KEY` in `.env`: pay per use, the simplest choice for a team.
- `CLAUDE_CODE_OAUTH_TOKEN` in `.env`, created with `claude setup-token` on a machine with a browser (needs a Pro, Max, Team or Enterprise plan; check Anthropic's terms for automated use). The API key wins when both are set.
- Log in once inside the container: `docker compose run --rm worker claude`. The login is kept on the `data` volume.

## The GitHub App

1. GitHub → Settings → Developer settings → GitHub Apps → **New GitHub App**.
2. **Webhook URL:** your public API URL + `/webhooks/github`, or your smee.io channel. **Webhook secret:** the value of `GITHUB_WEBHOOK_SECRET`.
3. **Repository permissions:**
   - Pull requests: read and write (comments and reviews)
   - Contents: read-only (the PR's code and `tests/qa/`)
   - Issues: read-only (for `@verdictqa review` comments)
   - Deployments: read-only
   - Checks: read and write (optional: the advisory **VerdictQA review** check)
4. **Subscribe to events:** Pull request, Issue comment, Deployment status.
5. Create it, generate a private key (keep it outside the repo), and **install it on the repos you want reviewed** (_Only select repositories_).
6. Create the labels: `gh label create verdictqa-review` and `gh label create ready-for-qa`.

Put `GITHUB_APP_ID`, `GITHUB_PRIVATE_KEY_PATH` and `GITHUB_WEBHOOK_SECRET` in `.env`.

## Webhooks and the worker (`apps/api`)

The API receives the GitHub App's webhooks and adds a job or review to a SQLite
table; the worker takes them one at a time.

```sh
npm run dev -w apps/api      # API on http://localhost:3000 (GET /health, POST /webhooks/github)
npm run smee -w apps/api     # forwards GitHub's webhooks from smee.io to localhost
npm run worker -w apps/api   # runs queued jobs and reviews
```

For a QA job (`ready-for-qa` label), the worker:

1. **Finds the test URL:** the Vercel preview of the PR's commit, found through Vercel's API and waited for while it builds. If there is none, `target.stagingUrl`. If neither, it skips. Production is refused unless `target.allowProduction` is set.
2. **Loads the tests:** `tests/qa/` at the PR's commit, through the GitHub contents API.
3. **Runs them:** the same flow as [`qa run`](qa-cli.md#run-the-tests-qa-run): reuse or write tests, run, triage, repair, usage cap.
4. **Comments:** one comment per PR with ✓ / ✗ / ⚠ per criterion, triage reasons, failure screenshots and usage, then a summary on the Jira ticket. A PR without a Jira key, or without a test URL, gets a short comment saying why.

A crashed job is retried up to 2 more times, then marked failed, with a comment.

- **Signature:** every webhook's `X-Hub-Signature-256` is checked against the raw body with the App's webhook secret. Anything unsigned or changed gets a 401.
- **Settings** go in `.env` (see `.env.example`). For previews the worker needs `VERCEL_TOKEN` and `VERCEL_PROJECT` (optionally `VERCEL_TEAM`). `QA_TICKETS_FILE` reads tickets from Markdown instead of Jira, and `QA_DB_PATH` moves the database (default `data/qa.db`, git-ignored).
- **NestJS runs under tsx**, like the engine. esbuild emits no decorator metadata, so constructor dependencies are named with `@Inject(...)`.

## Dashboard login (`apps/web`)

```sh
npm run dev -w apps/api   # API on :3000
npm run dev -w apps/web   # dashboard on http://localhost:3001 (proxies /api/* to the API)
```

- **Login** uses the GitHub App's OAuth flow. Add `<WEB_URL>/api/auth/github/callback` as the App's **Redirect URI**, generate a **client secret** (App → Credentials → Client secrets), and set `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` and `ENCRYPTION_KEY` in `.env`. `GITHUB_APP_SLUG` enables the "Install App" button. Only users with access to an installation of the App get a session.
- **Sessions:** an httpOnly, SameSite=Lax cookie holding a random token. The database stores only its SHA-256 hash, plus the user's GitHub token encrypted. When GitHub stops accepting the token, the session ends.
- **Protected API:** every dashboard route needs a session. `/health`, `/webhooks/github`, `/artifacts` and the login routes are public.
- **Access:** every repo, run and settings endpoint only shows repos the user can reach through the App's installations; others are 404. **Repos start switched off**, and the worker skips work for repos that are off.

## MCP server (use VerdictQA from Claude Code)

`apps/api/src/mcp.ts` is a small MCP server over stdio with four tools:
`list_runs` (filter by repo, ticket and result), `get_run` (verdicts, reasons,
screenshots, the generated test and usage), `rerun`, and `list_findings` (code
review findings for a repo or PR, to fix them from Claude Code). This repo's
[`.mcp.json`](../.mcp.json) registers it, so Claude Code offers it when opened
here. Ask, for example, "why did the last PD-2 run fail?".

- **Docker:** point your MCP client at `docker compose exec -T api verdictqa mcp`.
- **Access:** it reads the database directly, with the same access as whoever runs it on that machine (every repo, no GitHub login). Keep it local; never expose it over a network.

## Secrets, screenshots and logs

- **Encrypted credentials:** with `ENCRYPTION_KEY` (32 random bytes, hex) set, credentials are stored AES-256-GCM-encrypted in the `credentials` table and decrypted only when used. Store the Jira token with `npm run credentials -w apps/api -- set JIRA_API_TOKEN` (in Docker: `docker compose exec api npm run credentials -w apps/api -- set JIRA_API_TOKEN`). It reads the value from `.env`, never from the command line; then remove it from `.env`. `list` shows names only. No API route returns a secret.
- **Masked logs:** the CLI, the API and the worker mask the values of secret variables, token-shaped strings (Atlassian, GitHub, Anthropic, private keys, Bearer and Basic headers) and email addresses.
- **Code sent for review** has secrets masked before any model call.
- **Screenshots:** each run is written to `data/artifacts/<runId>/` (`QA_ARTIFACTS_DIR`). `GET /artifacts/:runId/<file>` serves **images only**, from that run's own folder; `../`, other runs, traces and JSON get a 404. PR comments link failure screenshots to `PUBLIC_URL` (default `http://localhost:3000`).
- **Run reports:** Playwright copies its config, including the Vercel bypass header, into `playwright.json`. The runner masks that before the report is kept.
- **Traces** record request headers, so none are kept while the Vercel bypass secret is set. Without it, traces of failed tests are kept; they are never served and never committed (`data/` and `runs/` are git-ignored).

## Database (`packages/db`)

Drizzle ORM on SQLite (`better-sqlite3`), in `data/qa.db` by default
(`QA_DB_PATH` changes it).

```sh
npm run db:generate -w packages/db   # write a migration after changing src/schema.ts
npm run db:migrate -w packages/db    # apply pending migrations
```

Opening the database (API, worker) applies pending migrations too.
