# Contributing

Thanks for helping. Bug reports, wrong verdicts with a screenshot, and small
focused pull requests are all welcome.

## Set up

Needs Node.js 22.12 or newer and the [Claude Code](https://code.claude.com) CLI
(logged in) for anything that calls the model.

```sh
npm install
cp qa.config.example.yaml qa.config.yaml
cp .env.example .env
npm run check        # lint, format check, typecheck and every test
```

Run the parts locally:

```sh
npm run dev -w apps/api      # API on :3000
npm run worker -w apps/api   # worker (runs the tests)
npm run smee -w apps/api     # forwards GitHub webhooks to localhost
npm run dev -w apps/web      # dashboard on :3001
```

[docs/architecture.md](docs/architecture.md) explains how the pieces fit;
[docs/configuration.md](docs/configuration.md) lists every setting.

## Rules of the codebase

- **Every package lists what it imports** in its own `package.json`; workspace packages depend on each other as `"@qa/shared": "*"`.
- **TypeScript runs from source** through tsx. NestJS providers use explicit `@Inject(...)`, because tsx (esbuild) emits no decorator metadata.
- **Database changes** go in `packages/db/src/schema.ts`, then `npm run db:generate -w packages/db`. Keep migrations additive (new tables and columns): SQLite table rebuilds fail inside a migration while foreign keys point at the table.
- **Secrets never go into code, logs, fixtures or commits.** `.env`, `qa.config.yaml`, `*.pem`, `data/` and `runs/` are git-ignored; keep `.env.example` blank.
- **Production is never tested** except in read-only smoke mode, and only `qa.config.yaml` can allow it, never the dashboard.
- **Tests come with changes.** Vitest sits next to each package (`test/`); mock the network, never call Jira, GitHub, Vercel or Claude from a test.
- Keep changes small and focused, and match the style around them. Prettier and ESLint decide formatting (`npm run format`).

## Changing a prompt

Prompts live next to their step in `packages/engine/src/` (`parse.ts`,
`plan.ts`, `triage.ts`, `repair.ts`). Try a change against the five demo
tickets in [docs/jira-tickets.md](docs/jira-tickets.md)
(`npm run qa -- run --all --tickets docs/jira-tickets.md --regenerate`), and
note the result in [docs/prompt-notes.md](docs/prompt-notes.md).

## Pull requests

1. Branch from `main`.
2. `npm run check` passes.
3. Describe what changed, why, and how you verified it (a test, or a run with its result).

By contributing you agree that your work is released under the [MIT License](LICENSE).
