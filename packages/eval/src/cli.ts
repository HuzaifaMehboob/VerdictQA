import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { askClaude, childEnv, runProcess } from '@qa/engine';
import { LEVEL_PROFILES } from '@qa/review';
import { loadConfig } from '@qa/shared';
import { loadDataset, pickEntries } from './dataset';
import { fetchPr } from './fetch-pr';
import { readLabels, scoreTable, writeReport, type RunFile } from './report';
import { FLOWS, runEval, type EntryResult, type EvalLevel } from './run';
import { compareRuns, scoreRun } from './score';

const CACHE_DIR = fileURLToPath(new URL('../.cache', import.meta.url));
const RESULTS_DIR = fileURLToPath(new URL('../results', import.meta.url));

const USAGE = `Usage:
  npm run eval -w @qa/eval -- run --flow <review|review-pack> --level <low|medium|high> [--pilot] [--limit N] [--only id,id] [--yes]
  npm run eval -w @qa/eval -- score <results.json> [more.json ...] [--labels labels.csv]
  npm run eval -w @qa/eval -- compare <a.json> <b.json>`;

const log = (line: string) => console.error(line);

async function run(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      flow: { type: 'string' },
      level: { type: 'string' },
      limit: { type: 'string' },
      only: { type: 'string' },
      pilot: { type: 'boolean' },
      yes: { type: 'boolean' },
    },
  });
  const flow = values.flow ?? '';
  if (!(FLOWS as readonly string[]).includes(flow))
    throw new Error(`--flow must be one of: ${FLOWS.join(', ')}`);
  const level = values.level as EvalLevel;
  if (!(level in LEVEL_PROFILES)) throw new Error('--level must be low, medium or high');
  const limit = values.limit === undefined ? undefined : Number(values.limit);
  if (limit !== undefined && !(Number.isInteger(limit) && limit > 0)) {
    throw new Error('--limit must be a whole number above 0');
  }

  const all = await loadDataset();
  const entries = pickEntries(all, { only: values.only, pilot: values.pilot, limit });
  const profile = LEVEL_PROFILES[level];
  const { models: config } = loadConfig();
  const models = { model: config[profile.model], verifyModel: config[profile.verifyModel] };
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
    ask: (request) => askClaude(request, { log }),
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
  const cwd = fileURLToPath(new URL('../../..', import.meta.url));
  const output = await runProcess('git', ['rev-parse', 'HEAD'], {
    cwd,
    env: childEnv(() => false),
  });
  return output.code === 0 ? output.stdout.trim() : 'unknown';
}

const commands: Record<string, (args: string[]) => Promise<void>> = { run, score, compare };

const [name = '', ...rest] = process.argv.slice(2);
const command = commands[name];
if (!command) {
  console.error(USAGE);
  process.exitCode = 1;
} else {
  await command(rest).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
