import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Ask } from '@qa/engine';
import { judgeCsv, judgeResults } from './judge';
import { labelsCsv, readLabels, type RunFile } from './report';
import { FLOWS, runEval, type EntryResult, type Flow, type RunEvalOptions } from './run';
import { scoreRun, type RunScore } from './score';

/**
 * Compares the flows on the same PRs, each run several times: the spread between two
 * runs of one flow is the noise a real difference has to beat. Everything is saved
 * after each PR, so an interrupted bench goes on where it stopped.
 */

export interface BenchOptions extends Omit<RunEvalOptions, 'flow' | 'ask' | 'done' | 'onProgress'> {
  dir: string;
  passes: number;
  flows?: readonly Flow[];
  ask: RunEvalOptions['ask'];
  judgeModel: string;
  /** Git SHA of the code under test: a bench never mixes two. */
  sha: string;
  date: string;
  runModels: RunFile['models'];
}

export interface FlowSummary {
  flow: Flow;
  scores: RunScore[];
  /** Mean over the passes. */
  recall: number;
  findingsPerReview: number;
  costUsd: number;
  minutes: number;
  /** Mean of the passes that were labelled. */
  precision?: number;
  /** The widest recall gap between two passes. */
  noise: number;
}

/** Fingerprint of what makes two runs comparable. */
const setupOf = (options: BenchOptions) => ({
  sha: options.sha,
  level: options.level,
  models: options.runModels,
  judgeModel: options.judgeModel,
  entries: options.entries.map((entry) => entry.id),
});

export async function runBench(options: BenchOptions): Promise<FlowSummary[]> {
  const { dir, passes, flows = FLOWS, entries, log } = options;
  await mkdir(dir, { recursive: true });
  const setupFile = path.join(dir, 'setup.json');
  const setup = JSON.stringify(setupOf(options), null, 2);
  if (!existsSync(setupFile)) await writeFile(setupFile, setup);
  else if ((await readFile(setupFile, 'utf8')) !== setup) {
    throw new Error(
      `${dir} holds a bench of other code, models or PRs. Pick another --name, or go back to that setup.`,
    );
  }
  const judge: Ask = async (request) => (await options.ask(request)).text;
  const scores = new Map<Flow, RunScore[]>(flows.map((flow) => [flow, []]));

  // Flow by flow within a pass, so a change in the service over time hits them all.
  for (let pass = 1; pass <= passes; pass++) {
    for (const flow of flows) {
      const stem = path.join(dir, `${flow}-${pass}`);
      const saved = await readSaved(`${stem}.json`);
      log(`== ${flow}, pass ${pass} of ${passes}`);
      const save = (results: EntryResult[]) =>
        writeFile(
          `${stem}.json`,
          JSON.stringify(fileOf(options, flow, results, new Map()), null, 2),
        );
      const results = await runEval({ ...options, flow, done: saved?.results, onProgress: save });
      await judgeResults({
        results,
        entries,
        ask: judge,
        model: options.judgeModel,
        onProgress: () => save(results),
      });

      const labelsFile = `${stem}.labels.csv`;
      if (!existsSync(labelsFile)) await writeFile(labelsFile, labelsCsv(results, entries));
      const labels = readLabels(await readFile(labelsFile, 'utf8'));
      await writeFile(`${stem}.judge.csv`, judgeCsv(results, entries));
      const file = fileOf(options, flow, results, labels);
      await writeFile(`${stem}.json`, JSON.stringify(file, null, 2));
      scores.get(flow)!.push(file.score);
    }
  }
  const summaries = flows.map((flow) => summarize(flow, scores.get(flow)!));
  await writeFile(path.join(dir, 'summary.md'), benchTable(options, summaries));
  return summaries;
}

async function readSaved(file: string): Promise<RunFile | undefined> {
  return existsSync(file) ? (JSON.parse(await readFile(file, 'utf8')) as RunFile) : undefined;
}

const fileOf = (
  options: BenchOptions,
  flow: Flow,
  results: EntryResult[],
  labels: Map<string, boolean>,
): RunFile => ({
  flow,
  level: options.level,
  date: options.date,
  sha: options.sha,
  models: options.runModels,
  results,
  score: scoreRun(results, options.entries, labels),
});

const mean = (values: number[]) =>
  values.length ? values.reduce((total, value) => total + value, 0) / values.length : 0;

function summarize(flow: Flow, scores: RunScore[]): FlowSummary {
  const recalls = scores.map((score) => score.byMeaning?.recall ?? 0);
  const labelled = scores.flatMap((score) => score.precision ?? []);
  return {
    flow,
    scores,
    recall: mean(recalls),
    findingsPerReview: mean(scores.map((score) => score.findingsPerReview)),
    costUsd: mean(scores.map((score) => score.costUsd / Math.max(1, score.entries))),
    minutes: mean(scores.map((score) => score.medianMs)) / 60_000,
    ...(labelled.length > 0 && { precision: mean(labelled) }),
    noise: Math.max(...recalls) - Math.min(...recalls),
  };
}

/** What the numbers allow to say about one flow against the review of today. */
export function verdict(base: FlowSummary, flow: FlowSummary, bugs: number): string {
  // One bug is the smallest step recall can take: a smaller "noise" is luck.
  const noise = Math.max(base.noise, flow.noise, bugs ? 1 / bugs : 0);
  const gain = flow.recall - base.recall;
  if (gain < -noise) return 'finds fewer bugs';
  if (gain <= noise) return 'no difference beyond the noise';
  if (base.precision === undefined || flow.precision === undefined) {
    return 'finds more bugs; label the findings to see whether precision held';
  }
  return flow.precision < base.precision - 0.05
    ? 'finds more bugs, but precision dropped'
    : 'better: finds more bugs and precision held';
}

export function benchTable(
  options: Pick<BenchOptions, 'level' | 'sha' | 'runModels' | 'passes' | 'entries' | 'judgeModel'>,
  summaries: FlowSummary[],
): string {
  const pct = (value: number) => `${(value * 100).toFixed(0)}%`;
  const base = summaries.find((summary) => summary.flow === 'review');
  const bugs = summaries[0]?.scores[0]?.bugsTotal ?? 0;
  const rows = summaries.map((s) =>
    [
      s.flow,
      `${pct(s.recall)} (±${pct(s.noise)})`,
      s.precision === undefined ? 'not labelled' : pct(s.precision),
      s.findingsPerReview.toFixed(1),
      `$${s.costUsd.toFixed(2)}`,
      `${s.minutes.toFixed(1)} min`,
      base && s !== base ? verdict(base, s, bugs) : 'today',
    ].join(' | '),
  );
  return [
    `# Bench: ${options.level}, ${options.entries.length} PRs, ${options.passes} pass(es)`,
    '',
    `Code ${options.sha.slice(0, 7)} · review ${options.runModels.model} · verify ${options.runModels.verifyModel} · judge ${options.judgeModel}`,
    '',
    '| Flow | Recall (spread) | Precision | Findings per review | Cost per review | Median time | Against today |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...rows.map((row) => `| ${row} |`),
    '',
    `Recall counts the ${bugs} known bugs that a finding describes, by the judge. Check its decisions in the .judge.csv files before trusting it.`,
    '',
  ].join('\n');
}
