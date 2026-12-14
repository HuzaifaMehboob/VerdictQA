# VerdictQA · Launch readiness plan (open source + other organizations)

_Created: 2026-12-09 · Based on `progress-status.md` (last updated 2026-12-09, branch `review-status`)_

## Goal

Make VerdictQA safe, installable and trustworthy for teams other than the maintainer, then make the repo public and tag `v1.0.0`. **Feature freeze:** no new features except those listed here until v1.0.0 ships.

## Rules for working through this plan

- Work in the order of the sections below. Finish section 1 before starting section 2.
- One PR per item (or small group of related items). Label every PR `verdictqa-review`.
- Keep test PRs **#5, #8, #16, #18, #21** open and unmerged; they are the live review checks.
- Keep model calls to a minimum in live tests (subscription only, no API key during development).
- **Do not make the repo public** until every item in section 1 is done, and ask the maintainer first.
- Tick each box when its PR is merged and add the PR number.

---

## 1. Must fix before the repo goes public

- [x] **1.1 Playwright `trace.zip` leaks the Vercel bypass header.** (#36: no traces while the bypass secret is set; the old traces were deleted 2026-12-12)
  - Disable traces for protected previews, or strip the `x-vercel-protection-bypass` header from traces and delete traces after triage.
  - Done when: no stored trace, screenshot, log or report contains the bypass secret (add a test that asserts this).
- [x] **1.2 Secret scan of the full git history.** (#36, #38)
  - Remove `JIRA_API_TOKEN` from `.env` (store it with the credentials command instead).
  - Run `gitleaks detect` (or `trufflehog git`) over the whole history.
  - Rotate every secret ever committed: Jira token, GitHub App private key, webhook secret, Vercel bypass secret.
  - Checked 2026-12-09: the App private key (`*.pem`), `.env` and `qa.config.yaml` are git-ignored, and `git log --all` shows no commit that ever added the key or `.env`. The scan is still needed for secrets pasted into other files.
  - If secrets exist in history: publish from a clean history (squash into a fresh repo) or rewrite history before going public.
  - Add `gitleaks` to CI so it can't happen again.
  - Done when: scan of full history is clean, CI runs the scan on every PR.
  - Status 2026-12-12: the full-history gitleaks run is clean and CI scans every push and PR (#36). Left: move `JIRA_API_TOKEN` to encrypted storage (the worker reads tickets with it from the fix that follows #37), then rotate the Jira token and the Vercel bypass secret.
  - Done 2026-12-14: `JIRA_API_TOKEN` lives in encrypted storage only (#38), and the Jira token and Vercel bypass secret are rotated, the old ones revoked.
- [x] **1.3 Land open PRs.** (#30 merged; #27 is a draft)
  - Merge #30 (`review-status`).
  - #27 (`code-graph`) stays a draft until after v1.0.0 (section 5): nothing uses the graph yet. It regenerates its migration when it lands.
  - Done when: `main` has a single, linear migration sequence and CI is green.
- [x] **1.4 Re-queue jobs stuck in `running` after a worker restart.** (#36)
  - On worker start, find jobs in `running` whose lease/heartbeat expired and move them back to `queued` (with an attempt counter and a max-attempts limit).
  - Done when: killing the worker mid-run and restarting it finishes the job automatically (covered by a test).
- [x] **1.5 Safe for untrusted PRs and networks.** (#40, #41, #42; found in a review on 2026-12-12)
  - The API and dashboard listen on `127.0.0.1` only (#40).
  - Only the repo's owner, members and collaborators can start a review by comment (#41).
  - The reviewer's Read, Grep and Glob stay inside the PR's checkout. Claude and the generated tests get no app secrets, and everything posted on a PR is masked (#42).
  - Left for after v1.0.0: run generated tests in their own container, so they cannot read the worker's key file.

## 2. Needed so another organization can install and run it

- [ ] **2.1 Ready-built, slim Docker images.**
  - Multi-stage build: production dependencies only; Playwright browsers only in the worker image; API and web images without browsers.
  - Publish images to GitHub Container Registry (`ghcr.io/huzaifamehboob/verdictqa-*`) on every release tag via CI.
  - `docker-compose.yml` uses published images by default; building locally stays optional.
  - Target: API/web images well under 500 MB; document the worker image size.
  - Done when: a fresh machine runs `docker compose pull && docker compose up -d` with no local build.
- [ ] **2.2 One-step GitHub App setup.**
  - Use GitHub's App manifest flow (a "Create GitHub App" page or `verdictqa setup github` script) that pre-fills name, webhook URL, events and permissions.
  - Document every permission the App needs and why; decide on Checks: Read & write (advisory Check Run) and include it in the manifest if kept.
  - Done when: a new org can create and install its App in under 5 minutes without editing permissions by hand.
- [ ] **2.3 Production webhooks without smee.**
  - smee stays for local development only (compose profile `dev`).
  - Document production setup: public HTTPS URL or reverse proxy (Caddy example), webhook secret, signature verification.
  - Done when: the docs include a working production example and smee is off by default.
- [ ] **2.4 Model access for organizations.**
  - Support `ANTHROPIC_API_KEY` as the documented default for organizations; keep Claude subscription login as an option for individuals.
  - Check Anthropic's current terms on using subscription logins in automated tools run for other teams, and word the docs accordingly.
  - Show estimated cost per review in the docs, based on measured numbers.
  - Done when: a team can run VerdictQA with only an API key, and the docs explain both options.
- [ ] **2.5 Make Jira optional.**
  - Code review must work with no ticket tracker configured.
  - Criteria testing falls back to an acceptance-criteria checklist in the PR description (e.g. a `## Acceptance criteria` section) when no Jira ticket is found.
  - Keep the tracker behind an interface so Linear / GitHub Issues can be added later.
  - Done when: a repo with no Jira config gets a full review, and criteria tests run from the PR description.
- [ ] **2.6 Safe cost defaults (cost plan item 5).**
  - Huge-PR policy: about 4 model calls per review by default; "continue" via `@verdictqa review`.
  - Defaults for new repos: maximum level Medium, a monthly budget per repo, a call cap per review.
  - Done when: a new install can't exceed its configured budget, and the PR comment says when a cap was hit.
- [ ] **2.7 Data and privacy page (`docs/data-and-privacy.md`).**
  - What is sent to the model (diffs, file excerpts, screenshots, ticket text), what is stored locally, for how long, and how to delete it.
  - Done when: the page exists and is linked from the README.
- [ ] **2.8 Operations basics.**
  - `/health` endpoint for API and worker.
  - Migrations run automatically on startup (with a lock).
  - SQLite backup and restore guide (e.g. `sqlite3 .backup`, volume snapshot) and an upgrade guide between versions.
  - Done when: docs cover backup, restore and upgrade, and health checks are used in `docker-compose.yml`.

## 3. Open-source hygiene

- [ ] **3.1 Community files:** `SECURITY.md` (private vulnerability reporting), `CODE_OF_CONDUCT.md`, issue templates (bug, feature), PR template, `CHANGELOG.md`.
- [ ] **3.2 Releases:** semantic version tags, release notes generated from the changelog, images published per tag (see 2.1).
- [ ] **3.3 CI for outside contributors:** all tests pass on forks with no secrets; model calls mocked in unit tests; live tests behind a separate, maintainer-only workflow.
- [ ] **3.4 Reference docs:**
  - every environment variable (name, default, required or optional)
  - `qa.config.yaml` options (template: `qa.config.example.yaml`)
  - review levels, labels (`verdictqa:low|medium|high`) and comment commands
  - troubleshooting for the most likely setup failures (webhook not received, App permissions, preview not found, model auth, Docker memory)
- [ ] **3.5 Timed fresh install.** Someone other than the maintainer (or a clean machine) follows only the README; record time taken and every point they get stuck; fix each one. Target: first review in under 30 minutes.
- [ ] **3.6 Public demo repo** with planted-bug PRs so people can see VerdictQA work before installing.
- [ ] **3.7 Clean-up:** check whether any model call uses the `models.summarize` setting (it appears in config, test fixtures and run-usage tracking), then delete it or wire it up; label 5–10 `good first issue` items.

## 4. Proof it works (launch)

- [ ] **4.1 Dogfood on 20–30 real PRs** (the maintainer's own projects), including a private benchmark PR with 5 known real bugs.
- [ ] **4.2 Publish honest numbers:** bugs caught, false comments, cost per review, average review time. Put them in the README.
- [ ] **4.3 Demo GIF:** label a PR → live status → review comment + criteria results.
- [ ] **4.4 Rebuild and verify the Docker stack** so #28–#30 (and everything above) are live; confirm with test PRs #5, #8, #16, #18, #21.
- [ ] **4.5 Tag `v1.0.0`**, write release notes, make the repo public (ask the maintainer first), then launch posts (Show HN, r/QualityAssurance, LinkedIn).

## 5. After v1.0.0 (do not block the launch)

- Code graph, next plan: `./indexing` subpath export, re-resolve import edges on incremental updates and removals, indexer-scoped deletes for composite indexes; then wire the graph into the review agent.
- Cost plan item 6: try `--effort` low/medium on the reviewer (keep only if all 5 real bugs on the benchmark PR are still found).
- Cost plan item 7: Sonnet to write tests, Opus as fallback.
- Quality: shorter comments; recall check of a confirmed finding's pattern across the rest of the diff.
- Linear / GitHub Issues as ticket sources.
- PostgreSQL option for larger installs.
- Story points in retros.

---

## Suggested order at a glance

1. Section 1 (security and stability): 1.1 → 1.2 → 1.3 → 1.4
2. Section 2 (installability): 2.1, 2.2, 2.3, 2.4, 2.6, then 2.5, 2.7, 2.8
3. Section 3 (docs, CI, fresh install)
4. Section 4 (dogfood, numbers, launch)

If time allows only one extra feature before launch, choose **2.5 Make Jira optional**: it opens VerdictQA to every team that doesn't use Jira.
