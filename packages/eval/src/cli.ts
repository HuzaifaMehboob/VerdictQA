import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { openDb, upsertRepo } from '@qa/db';
import { askClaude, childEnv, runProcess } from '@qa/engine';
import { DrizzleGraphStore, IndexSource, reviewContextSource } from '@qa/graph';
import { gitContextSource, LEVEL_PROFILES } from '@qa/review';
import { loadConfig } from '@qa/shared';
import { runBench } from './bench';
import { DATASET_FILE, loadDataset, pickEntries } from './dataset';
import { fetchPr } from './fetch-pr';
import { readLabels, scoreTable, writeReport, type RunFile } from './report';
import {
  EvalStoppedError,
  FLOWS,
  runEval,
  type ContextFor,
  type EntryResult,
  type EvalLevel,
  type Flow,
} from './run';
import { compareRuns, scoreRun } from './score';

const CACHE_DIR = fileURLToPath(new URL('../.cache', import.meta.url));
const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const RESULTS_DIR = fileURLToPath(new URL('../results', import.meta.url));

const USAGE = `Usage:
  npm run eval -w @qa/eval -- bench --name <name> [--level medium] [--passes 2] [--repo calcom] [--split tune|holdout] [--only id,id] [--yes]
  npm run eval -w @qa/eval -- run --flow <review|review-pack|review-graph> --level <low|medium|high> [--pilot] [--limit N] [--repo calcom] [--split tune|holdout] [--only id,id] [--yes]
  npm run eval -w @qa/eval -- score <results.json> [more.json ...] [--labels labels.csv]
  npm run eval -w @qa/eval -- compare <a.json> <b.json>
  npm run eval -w @qa/eval -- describe`;

const log = (line: string) => console.error(line);

/** The pack's code source, as the worker builds it. The graph lives in its own database file. */
const contextFor: ContextFor = async ({ flow, entry, dir, changedPaths }) => {
  const git = { repoDir: dir, baseSha: entry.baseSha };
  if (flow === 'review-pack') return { source: gitContextSource(git) };
  const dbPath = path.join(CACHE_DIR, 'graph.db');
  const db = openDb(dbPath);
  try {
    const result = await reviewContextSource({
      ...git,
      repo: entry.repo,
      installationId: 0,
      changedPaths,
      graph: {
        store: new DrizzleGraphStore(db),
        repoId: (repo, installationId) => upsertRepo(db, repo, installationId),
        mcp: { dbPath, root: ROOT },
      },
      log: (line) => log(`  ${line}`),
    });
    // The worker falls back to search; here that would measure the wrong flow.
    if (!(result.source instanceof IndexSource)) throw new Error('the code graph was not built');
    closeLater.push(() => db.$client.close());
    return result;
  } catch (error) {
    db.$client.close();
    throw error;
  }
};
const closeLater: (() => void)[] = [];

const evalModels = (level: EvalLevel) => {
  const { models: config } = loadConfig();
  const profile = LEVEL_PROFILES[level];
  return {
    config,
    profile,
    models: { model: config[profile.model], verifyModel: config[profile.verifyModel] },
  };
};

const askModel = (request: Parameters<typeof askClaude>[0]) => askClaude(request, { log });

async function bench(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      name: { type: 'string' },
      level: { type: 'string', default: 'medium' },
      passes: { type: 'string', default: '2' },
      repo: { type: 'string' },
      split: { type: 'string' },
      only: { type: 'string' },
      yes: { type: 'boolean' },
    },
  });
  if (!values.name || !/^[\w.-]+$/.test(values.name)) {
    throw new Error('--name is needed: letters, digits, dots and dashes');
  }
  const level = values.level as EvalLevel;
  if (!(level in LEVEL_PROFILES)) throw new Error('--level must be low, medium or high');
  const passes = Number(values.passes);
  if (!(Number.isInteger(passes) && passes > 0)) throw new Error('--passes must be a whole number');
  const entries = pickEntries(await loadDataset(), values).filter((entry) => !entry.smoke);
  const { config, profile, models } = evalModels(level);
  const reviews = entries.length * FLOWS.length * passes;
  console.log(
    `${entries.length} PRs × ${FLOWS.length} flows × ${passes} pass(es) = ${reviews} reviews: at most ` +
      `${reviews * profile.maxCalls} review calls and ${reviews} judge calls ` +
      `(review ${models.model}, verify ${models.verifyModel}, judge ${config.repair}). Most reviews use far fewer.`,
  );
  if (!values.yes) {
    console.log(
      'Nothing was run. Add --yes to start; run the same command again to go on after a stop.',
    );
    return;
  }
  const dir = path.join(RESULTS_DIR, `bench-${values.name}`);
  await runBench({
    dir,
    passes,
    entries,
    level,
    models: config,
    runModels: models,
    judgeModel: config.repair,
    fetchPr,
    contextFor,
    ask: askModel,
    workDir: CACHE_DIR,
    log,
    sha: await gitSha(),
    date: new Date().toISOString().slice(0, 10),
  });
  console.log(await readFile(path.join(dir, 'summary.md'), 'utf8'));
  console.log(`Saved in ${dir}`);
}

/** Fills the dataset's empty PR descriptions from GitHub, with `gh`. No model calls. */
async function describe(): Promise<void> {
  const entries = await loadDataset();
  let filled = 0;
  for (const entry of entries) {
    if (entry.description) continue;
    const output = await runProcess(
      'gh',
      ['api', `repos/${entry.repo}/pulls/${entry.pr}`, '--jq', '.body // ""'],
      { cwd: ROOT, timeoutMs: 30_000 },
    );
    const body = output.stdout.trim();
    if (output.code !== 0) log(`${entry.id}: ${output.stderr.trim().slice(0, 200)}`);
    else if (!body) log(`${entry.id}: the PR has no description`);
    else {
      entry.description = body;
      filled++;
    }
  }
  await writeFile(DATASET_FILE, `${JSON.stringify(entries, null, 2)}\n`);
  console.log(`Filled ${filled} description(s). Check the diff, then commit it.`);
}

async function run(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      flow: { type: 'string' },
      level: { type: 'string' },
      limit: { type: 'string' },
      only: { type: 'string' },
      repo: { type: 'string' },
      split: { type: 'string' },
      pilot: { type: 'boolean' },
      yes: { type: 'boolean' },
    },
  });
  const flow = values.flow as Flow;
  if (!FLOWS.includes(flow)) throw new Error(`--flow must be one of: ${FLOWS.join(', ')}`);
  const level = values.level as EvalLevel;
  if (!(level in LEVEL_PROFILES)) throw new Error('--level must be low, medium or high');
  const limit = values.limit === undefined ? undefined : Number(values.limit);
  if (limit !== undefined && !(Number.isInteger(limit) && limit > 0)) {
    throw new Error('--limit must be a whole number above 0');
  }

  const all = await loadDataset();
  const entries = pickEntries(all, { ...values, limit });
  const { config, profile, models } = evalModels(level);
  console.log(
    `${entries.length} entries × ${profile.maxCalls} calls = up to ${entries.length * profile.maxCalls} model calls` +
      ` (review ${models.model}, verify ${models.verifyModel}; an invalid answer adds a retry).`,
  );
  if (!values.yes) {
    console.log('Nothing was run. Add --yes to start.');
    return;
  }

  const results = await runEval({
    entries,
    flow,
    level,
    models: config,
    fetchPr,
    contextFor,
    ask: askModel,
    workDir: CACHE_DIR,
    log,
  });
  const report: RunFile = {
    flow,
    level,
    date: new Date().toISOString().slice(0, 10),
    sha: await gitSha(),
    models,
    results,
    score: scoreRun(results, all, new Map()),
  };
  const file = await writeReport(RESULTS_DIR, report, all);
  console.log(scoreTable(report));
  console.log(`Saved ${file}`);
}

async function score(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { labels: { type: 'string' } },
  });
  if (positionals.length === 0) throw new Error(USAGE);
  const runs = await Promise.all(positionals.map(readRun));
  const first = runs[0]!;
  if (runs.some((r) => r.flow !== first.flow || r.level !== first.level)) {
    throw new Error('All results files must have the same flow and level.');
  }
  // Batches are merged by entry id; a later file wins (e.g. a smoke entry run in every batch).
  const merged = new Map<string, EntryResult>();
  for (const result of runs.flatMap((r) => r.results)) merged.set(result.id, result);
  const results = [...merged.values()];
  const labels = values.labels ? readLabels(await readFile(values.labels, 'utf8')) : new Map();
  const all = await loadDataset();
  const report: RunFile = {
    ...first,
    sha: [...new Set(runs.map((r) => r.sha))].join(','),
    results,
    score: scoreRun(results, all, labels),
  };
  console.log(scoreTable(report));
  if (runs.length > 1) {
    const file = await writeReport(RESULTS_DIR, { ...report, flow: `${report.flow}-merged` }, all);
    console.log(`Saved ${file}`);
  }
}

async function compare(args: string[]): Promise<void> {
  if (args.length !== 2) throw new Error(USAGE);
  const [a, b] = await Promise.all(args.map(readRun));
  console.log(JSON.stringify(compareRuns(a!.score, b!.score), null, 2));
}

async function readRun(file: string): Promise<RunFile> {
  return JSON.parse(await readFile(file, 'utf8')) as RunFile;
}

async function gitSha(): Promise<string> {
  const output = await runProcess('git', ['rev-parse', 'HEAD'], {
    cwd: ROOT,
    env: childEnv(() => false),
  });
  return output.code === 0 ? output.stdout.trim() : 'unknown';
}

const commands: Record<string, (args: string[]) => Promise<void>> = {
  run,
  bench,
  describe,
  score,
  compare,
};

const [name = '', ...rest] = process.argv.slice(2);
const command = commands[name];
if (!command) {
  console.error(USAGE);
  process.exitCode = 1;
} else {
  await command(rest).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    if (error instanceof EvalStoppedError && name === 'bench') {
      console.error('Everything so far is saved: run the same command again to go on from here.');
    }
    process.exitCode = 1;
  });
  for (const close of closeLater) close();
}
