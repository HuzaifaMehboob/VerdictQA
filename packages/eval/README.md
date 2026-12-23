# @qa/eval

Measures the code review (`reviewDiff` from `@qa/review`) on PRs whose bugs are known:
recall, precision from human labels, tokens, tool turns, files read by more than one call, and time.
It makes real model calls through the local `claude` CLI (the subscription), so every run asks first.

## The dataset: `dataset/prs.json`

Each entry is one PR at fixed SHAs, with the bugs a later fix showed:

```json
{
  "id": "owner-repo-123",
  "repo": "owner/repo",
  "pr": 123,
  "title": "The PR's title",
  "description": "The PR's description",
  "baseSha": "<40-character SHA the PR was based on>",
  "headSha": "<40-character SHA of the PR's head>",
  "pilot": true,
  "bugs": [
    {
      "path": "src/file.ts",
      "start": 10,
      "end": 12,
      "note": "What was wrong",
      "source": "https://github.com/owner/repo/commit/<fix sha>"
    }
  ]
}
```

### Current contents: Greptile's public benchmark

The scored entries are the PRs from Greptile's AI code review benchmark
(<https://www.greptile.com/benchmarks>): one known bug each, in five public repos that Greptile
copied for the test (Sentry in Python, Cal.com in TypeScript, Grafana in Go, Keycloak in Java,
Discourse in Ruby), under `ai-code-review-evaluation/<repo>-greptile`. Running the same PRs makes
VerdictQA's catch rate comparable to the published numbers for Greptile, Cursor Bugbot, Copilot,
CodeRabbit and Graphite.

- **47 of the 50** are included. Left out until their location is confirmed by hand:
  Sentry PR 3 (the `sample_rate` code is not in the PR's diff as fetched), Sentry PR 5 (the base
  branch has moved, so the diff no longer matches the PR) and Grafana PR 8 (the published bug text
  does not match the PR's diff).
- Each bug's `path`, `start` and `end` were located from Greptile's description, inside the lines
  the PR changed. Entries whose note ends in "(location approximate: check)" should be confirmed
  against the PR before results are published.
- `description` is empty: PR bodies were not fetched. Greptile's tools saw them, so add them before
  comparing published numbers.
- The 10 pilot entries are two per repo. The smoke entries are this repo's PRs #16 and #18.
- Only Cal.com is TypeScript, the one language the context pack parses today, so compare the
  `review` and `review-pack` flows mainly on the Cal.com entries.

### How to curate

- **Scored entries** (target 50): public repos that are TypeScript, MIT or Apache licensed and
  actively maintained. Find follow-up commits whose subject says `fix` or `revert` and names the
  PR (`#123`), for example with `gh search commits`.
- **A bug** is the PR-head lines that the fix commit changed: `path`, `start` and `end` are line
  numbers in the file at `headSha`. `source` is the fix commit's URL.
- **Pilot:** mark the first 10 scored entries `"pilot": true`. Run them first to check the harness
  and the scoring before the full set.
- **Smoke set:** this repo's own test PRs #16 and #18, marked `"smoke": true`. They are always run
  and reported, but never counted in recall, precision or any total: they were made to test
  VerdictQA, so scoring them would flatter it. Their bugs come from their posted reviews,
  confirmed by reading the code.

Show the list to the maintainer before the baseline: it decides what the baseline measures.

## Comparing the flows: `bench`

One command answers the question "does the code graph help?":

```sh
npm run eval -w @qa/eval -- describe                             # once: PR descriptions, with gh, no model calls
npm run eval -w @qa/eval -- bench --name graph-1 --repo calcom   # prints the call ceiling and stops
npm run eval -w @qa/eval -- bench --name graph-1 --repo calcom --yes
```

It runs every flow over the same PRs twice, has a judge model read the findings, and writes
`results/bench-<name>/summary.md`: recall, spread between passes, findings, cost and time per review.

- **It can stop and go on.** Every PR is saved as it finishes. After two failed reviews in a row (no
  login, a usage limit) it stops; the same command goes on from there. A bench belongs to one commit,
  one set of models and one list of PRs, and refuses to continue with another.
- **A gain counts only above the noise:** the widest gap between two passes of one flow, and never
  less than one bug. With 10 PRs, one bug is 10 points of recall, so small gains need more PRs.
- **Check the judge** in the `.judge.csv` files (column `agree` is for you) before trusting recall.
- **Precision** needs labels: fill `valid` in the `.labels.csv` files and run the same command again.
  It makes no model calls then.

The `holdout` entries are for final results only. Tune prompts and models on `--split tune`.
All Cal.com entries are in `tune`, since they are the only ones the graph can parse today.

## Running

Needs `gh` logged in (for the diff) and `git` (a shallow fetch of the head and base commits). Private
repos, such as this repo's smoke entries, use `gh`'s token: git gets it in an auth header through
`GIT_CONFIG_*` environment variables, never in a URL, an argument or a config file. Downloads are cached in `.cache/` (git-ignored). Model names come from
`qa.config.yaml` (`models`), picked by the level's profile.

```sh
# Prints the call ceiling (entries × the level's maxCalls) and stops.
npm run eval -w @qa/eval -- run --flow review --level medium --pilot
# Starts it.
npm run eval -w @qa/eval -- run --flow review --level medium --pilot --yes
```

- `--flow review` is today's review. `--flow review-pack` adds the context pack (changed signatures,
  callers, types and tests in the prompt) from text search. `--flow review-graph` takes it from the
  code graph and gives the reviewer the graph tools: what a PR gets once a level turns the pack on.
  All three use the level's own limits, as the worker does. Compare the two with `compare`; each entry
  of a `review-pack` run also records the pack's report (`context`).
- `--pilot` runs only the pilot entries; `--limit N` the first N scored entries. Smoke entries
  are always added.
- `--only id,id` runs exactly those entries: use it to split the full set into batches and spread
  them over time, so a run does not hit the subscription's usage limits.

Each run writes `results/<date>-<flow>-<level>.json` (`-2`, `-3` for later batches on the same
day) with every entry's result, the score, the code's git SHA and the model names, plus a `.md`
table and a `.labels.csv`.

A PR that can no longer be fetched is recorded as `unavailable` and left out of the totals. A
review that fails is recorded as `failed`: its bugs count as missed and its tokens as spent.

## Scoring and labelling

```sh
npm run eval -w @qa/eval -- score results/a.json results/b.json --labels results/a.labels.csv
```

- Several results files are merged by entry id (a later file wins) and saved as a `-merged` run.
- **Recall by location**: a verified finding is on the bug's file within 5 lines of its range. It
  says nothing about what the finding is about.
- **Recall by the judge** (`bench` only): a finding describes the same problem as the bug.
- **Precision** comes only from labels. Open the `.labels.csv` (a fixed random pick of up to 30
  verified findings, the same on every run) and fill `valid` with `yes` or `no` after checking
  each finding against the code. Rows left empty are not counted.

## Noise

Model output varies between runs. Run the baseline twice on the pilot entries and compare:

```sh
npm run eval -w @qa/eval -- compare results/run-1.json results/run-2.json
```

It prints each metric's absolute difference. A later change has to beat that spread to count as
real.
