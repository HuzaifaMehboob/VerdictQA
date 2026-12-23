<div align="center">

# VerdictQA

**Self-hosted AI code review and QA for pull requests: reviews the diff, then tests the PR's preview against its ticket's acceptance criteria.**

[![CI](https://github.com/HuzaifaMehboob/VerdictQA/actions/workflows/ci.yml/badge.svg)](https://github.com/HuzaifaMehboob/VerdictQA/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Node 22+](https://img.shields.io/badge/node-%3E%3D22.12-brightgreen)
![Status: beta](https://img.shields.io/badge/status-beta-orange)

[Quick start](#quick-start) · [How it works](#how-it-works) · [Compared with other tools](#how-it-compares) · [Docs](#documentation)

![A VerdictQA review on a pull request: level, summary and merge confidence](docs/images/review-comment.png)

</div>

## What it does

VerdictQA is a GitHub App you run on your own machine or server. It uses your
team's own Claude access, so there is no per-seat fee and no code leaves your
infrastructure except the model calls you already make.

- **Code review.** Label a PR `verdictqa-review` (or comment `@verdictqa review`). You get one review with a summary, a 0–5 merge confidence, inline comments ranked P0 / P1 / P2 with one-click suggestions, and a Changes table with a diagram.
- **QA against the ticket.** Label a PR `ready-for-qa`. VerdictQA reads the linked Jira ticket, writes a Playwright test for each acceptance criterion, runs them on the PR's preview deployment, and reports ✓ / ✗ / ⚠ per criterion with screenshots.
- **Dashboard.** Switch repos on, read every review and run, re-run them, and set models, levels and budgets per repo.

## How it works

```mermaid
flowchart LR
  PR["Pull request<br/>labelled or commented"] --> API["API<br/>(GitHub webhook)"]
  API --> Q[("Queue<br/>SQLite")]
  Q --> W["Worker"]
  W --> R["Code review<br/>reviewer + verifier"]
  W --> T["QA run<br/>Playwright on the preview"]
  J["Jira ticket<br/>acceptance criteria"] --> T
  R --> C["One PR comment<br/>+ inline findings + check"]
  T --> C
  T --> JC["Summary on<br/>the Jira ticket"]
```

**Code review.** The reviewer reads the diff and can open any file in the PR's
checkout (read-only), so it catches a change that breaks a caller elsewhere. A
second, cheaper model checks every finding against the code and drops what it
can't confirm. Lockfiles, build output and files unchanged since the last
review are skipped before any model call.

**QA.** A test is written once per ticket and reused while its criteria stay the
same, so re-testing a PR whose tests pass needs no model call. When a test
fails, the model looks at the error and the screenshot and decides: **real bug**
(reported) or **broken test** (repaired and rerun once).

## Screenshots

|                                                                                    |                                                                                                     |
| ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| ![Inline finding with a one-click suggestion](docs/images/inline-finding.png)      | ![QA results per acceptance criterion with screenshots](docs/images/qa-results.png)                 |
| **Inline finding** with severity and a one-click fix                               | **QA results** per acceptance criterion                                                             |
| ![Dashboard overview: reviews, runs and usage](docs/images/dashboard-overview.png) | ![A run in the dashboard: verdicts, screenshots and the generated test](docs/images/run-detail.png) |
| **Dashboard** overview                                                             | **Run detail** with screenshots and the generated test                                              |

## Quick start

You need Docker with Compose, a GitHub App ([5-minute setup](docs/self-hosting.md#the-github-app)), and Claude access (an Anthropic API key or a Claude subscription). A Jira token is only needed for QA runs; for code review alone, keep the example `jira` values in `qa.config.yaml`.

```sh
git clone https://github.com/HuzaifaMehboob/VerdictQA.git && cd VerdictQA
cp .env.example .env                       # GitHub App, Claude access, ENCRYPTION_KEY
cp qa.config.example.yaml qa.config.yaml   # Jira site, staging and production URLs
docker compose up -d --build               # dashboard on http://localhost:3001
```

Then:

1. Open the dashboard, log in with GitHub and **switch your repo on** (repos start off).
2. Create the label: `gh label create verdictqa-review`.
3. Label a pull request `verdictqa-review`. The review appears within a few minutes.

No public URL? `docker compose --profile smee up -d` forwards GitHub's webhooks
through smee.io. Full setup, including the GitHub App permissions, is in
[self-hosting](docs/self-hosting.md).

## Using it

| You do                                                  | VerdictQA does                                                                                               |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Label a PR `verdictqa-review`                           | Reviews it, then re-reviews each push (changed files only)                                                   |
| Comment `@verdictqa review` or `@verdictqa review high` | Reviews it once, at that level (comments from the repo's owner, members and collaborators only)              |
| Label a PR `ready-for-qa`                               | Tests the preview against the Jira ticket's acceptance criteria                                              |
| React 👍 / 👎 on an inline comment                      | Learns: a kind of finding with enough 👎 from your team is turned off for the repo (P0s are always reported) |
| Add `.verdictqa/rules.md` to the repo                   | Applies your team's rules in every review                                                                    |

### Review levels

With no request, VerdictQA picks a level from the change: docs, tests and
styles only means Low, code means Medium, and paths you mark as risky mean High.

| Level  | Models (reviewer + verifier) | Inline comments | Max inline | Max model calls |
| ------ | ---------------------------- | --------------- | ---------- | --------------- |
| Low    | Haiku + Haiku                | P0              | 3          | 2               |
| Medium | Sonnet + Haiku               | P0, P1          | 10         | 10              |
| High   | Sonnet + Sonnet              | P0, P1, P2      | 50         | 25              |

Ask for a level with a label (`verdictqa:high`), a line in the PR description
(`VerdictQA: high`) or a comment (`@verdictqa review high`). Each repo can set
a maximum, a minimum and a monthly call budget. See
[configuration](docs/configuration.md#review-levels-and-path-rules-verdictqaconfigyml).

## How it compares

Hosted AI reviewers such as [CodeRabbit](https://www.coderabbit.ai),
[Greptile](https://www.greptile.com), [GitHub Copilot code review](https://docs.github.com/en/copilot/using-github-copilot/code-review/using-copilot-code-review)
and [Cursor Bugbot](https://cursor.com/bugbot) are mature products. VerdictQA
is younger and narrower. Here is where it differs:

|                            | VerdictQA                                                                                    | Hosted AI reviewers                                                                                                                      |
| -------------------------- | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| **Where it runs**          | Your machine or server (Docker)                                                              | The vendor's cloud. Some offer self-hosting on enterprise plans                                                                          |
| **Who pays for the model** | You, directly: your Anthropic API key or Claude plan                                         | Included in a per-seat or per-review plan                                                                                                |
| **Tests the running app**  | Yes: a verdict per Jira acceptance criterion, on the PR's deployed preview, with screenshots | Some do: [Greptile's TREX](https://www.greptile.com/docs/trex/overview) runs the app in its own sandbox and tests the flows a PR affects |
| **Codebase context**       | Reads the PR's checkout with search tools                                                    | Often a full index of the repository                                                                                                     |
| **Git hosts**              | GitHub only                                                                                  | Usually several                                                                                                                          |
| **Maturity**               | Beta, one maintainer                                                                         | Production, large teams                                                                                                                  |

**Pick VerdictQA if** you want code review and acceptance-criteria testing in
one place, your code must stay on your own infrastructure, or you already pay
for Claude and want reviews to cost only the model calls.

**Pick a hosted reviewer if** you want zero setup, GitLab or Bitbucket support,
or a tool with a long track record.

Vendor pricing and features change often. Check each vendor's site (this
table was last checked in December 2026).

## Status

VerdictQA is in **beta**. It reviews its own pull requests: every PR in this
repo is labelled `verdictqa-review`. Measured results on real pull requests
(bugs caught, false comments, cost per review) will be published here before
v1.0.0.

## Documentation

- [Self-hosting](docs/self-hosting.md): Docker, the GitHub App, webhooks, dashboard login, MCP server, secrets
- [Configuration](docs/configuration.md): `qa.config.yaml`, per-repo `.verdictqa/config.yml` and `.verdictqa/rules.md`
- [QA testing and the `qa` CLI](docs/qa-cli.md): tickets, test generation, `qa run`, protected previews, smoke mode
- [Architecture](docs/architecture.md)

## Development

Needs Node.js 22.12 or newer.

```sh
npm install
npm run check    # lint, format check, typecheck and tests: the same steps as CI
```

| Command                      | What it does                                 |
| ---------------------------- | -------------------------------------------- |
| `npm test`                   | Vitest in every package                      |
| `npm run lint`               | ESLint                                       |
| `npm run format`             | Prettier write (`format:check` to verify)    |
| `npm run typecheck`          | `tsc --noEmit` in every package              |
| `npm run <script> -w <path>` | Run one package's script, e.g. `-w apps/api` |

The repo is an npm workspace: `apps/api` (webhooks, worker, MCP server),
`apps/web` (dashboard), `packages/review` (code review), `packages/engine`
(QA and the `qa` CLI), `packages/db` (SQLite with Drizzle) and
`packages/shared` (config and settings). See [CONTRIBUTING](CONTRIBUTING.md).

## License

[MIT](LICENSE)
