import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { generateSpecs, specPathFor, type GenerateOptions } from './generate';
import type { Ticket } from './jira';
import { isSpecFresh } from './meta';
import {
  countResults,
  parsePlaywrightReport,
  reportErrors,
  type CriterionResult,
  type RunCounts,
} from './results';
import { triageFailures } from './repair';
import { newRunId, runPaths, runPlaywright, type RunPlaywrightOptions } from './runner';
import type { UsageMeter, UsageReport } from './usage';

export interface TestRun {
  runId: string;
  startedAt: string;
  durationMs: number;
  baseUrl: string;
  /** Spec files that ran, relative to the repo root. */
  files: string[];
  counts: RunCounts;
  results: CriterionResult[];
  /** Errors outside tests, e.g. the app did not start. */
  errors: string[];
  /** The run folder and the results file in it, relative to the repo root. */
  dir: string;
  resultsFile: string;
  /** Model usage of the whole run (saved separately as usage.json). */
  usage?: UsageReport;
  /** Set when the run stopped early, e.g. because the usage cap was reached. */
  stoppedBy?: string;
}

export interface RunTestsOptions {
  files: string[];
  baseUrl: string;
  /** Repo root: where playwright.config.ts is. */
  root: string;
  /** Parent folder of run folders, e.g. `<root>/runs`. */
  runsDir: string;
  /** Injected for tests. */
  runPlaywright?: (options: RunPlaywrightOptions) => Promise<unknown>;
}

/** Runs spec files with Playwright and saves `runs/<runId>/results.json`. */
export async function runTests(options: RunTestsOptions): Promise<TestRun> {
  const { root } = options;
  const runId = newRunId();
  const paths = runPaths(options.runsDir, runId);
  const relative = (file: string) => path.relative(root, file).split(path.sep).join('/');

  await mkdir(paths.dir, { recursive: true });
  const started = Date.now();
  const report = await (options.runPlaywright ?? runPlaywright)({
    files: options.files,
    baseUrl: options.baseUrl,
    root,
    runDir: paths,
  });
  const results = parsePlaywrightReport(report, root);

  const run: TestRun = {
    runId,
    startedAt: new Date(started).toISOString(),
    durationMs: Date.now() - started,
    baseUrl: options.baseUrl,
    files: options.files.map(relative),
    counts: countResults(results),
    results,
    errors: reportErrors(report),
    dir: relative(paths.dir),
    resultsFile: relative(paths.results),
  };
  await saveRun(run, root);
  return run;
}

/** Writes `results.json`, and `usage.json` when the run has usage, into the run folder. */
export async function saveRun(run: TestRun, root: string): Promise<void> {
  const { usage, ...results } = run;
  const write = (file: string, data: unknown) =>
    writeFile(path.join(root, run.dir, file), `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  await write('results.json', results);
  if (usage) await write('usage.json', usage);
}

export interface PreparedSpec {
  key: string;
  file: string;
  /** True when the saved spec was reused without any AI call. */
  reused: boolean;
}

export interface RunTicketsOptions
  extends Omit<GenerateOptions, 'outDir' | 'models'>, Omit<RunTestsOptions, 'files'> {
  models: GenerateOptions['models'] & { repair: string };
  /** Folder of generated specs, e.g. `<root>/tests/qa`. */
  testsDir: string;
  /** Regenerate every spec even when its ticket has not changed. */
  regenerate?: boolean;
  /** Where triage verdicts are cached; defaults to next to each spec. */
  triageCacheDir?: string;
  /** Counts the run's model calls; its report is saved as usage.json. */
  usage?: UsageMeter;
}

/**
 * Makes sure each ticket has a spec that matches its current criteria, then
 * runs them. Unchanged tickets reuse their saved spec, so a repeat run makes
 * no AI calls at all; changed or new tickets are regenerated first.
 */
export async function prepareSpecs(
  keys: string[],
  options: RunTicketsOptions,
): Promise<PreparedSpec[]> {
  const log = options.log ?? (() => {});
  const tickets = new Map<string, Ticket>();
  for (const key of keys) {
    const ticket = await options.getTicket(key);
    tickets.set(ticket.key, ticket);
  }

  const prepared: PreparedSpec[] = [];
  for (const ticket of tickets.values()) {
    const file = specPathFor(options.testsDir, ticket.key);
    const reused = !options.regenerate && (await isSpecFresh(file, ticket));
    log(
      reused
        ? `${ticket.key}: criteria unchanged, reusing ${path.basename(file)} (no AI call)`
        : `${ticket.key}: ${options.regenerate ? 'regenerating' : 'new or changed criteria, generating'}`,
    );
    prepared.push({ key: ticket.key, file, reused });
  }

  const stale = prepared.filter((spec) => !spec.reused).map((spec) => spec.key);
  if (stale.length > 0) {
    await generateSpecs(stale, {
      ...options,
      outDir: options.testsDir,
      getTicket: async (key) => tickets.get(key)!,
    });
  }
  return prepared;
}

/**
 * The whole flow for a set of tickets: reuse or write specs, run them,
 * triage and repair failures, and save results and usage in the run folder.
 * If the usage cap is reached during triage, the run keeps what it has and
 * says so in `stoppedBy`.
 */
export async function runTickets(
  keys: string[],
  options: RunTicketsOptions,
): Promise<{ specs: PreparedSpec[]; run: TestRun }> {
  const specs = await prepareSpecs(keys, options);
  const tested = await runTests({ ...options, files: specs.map((spec) => spec.file) });

  const { results, stoppedBy } = await triageFailures(tested.results, {
    ...options,
    model: options.models.repair,
    runDir: path.join(options.root, tested.dir),
  });
  const run: TestRun = {
    ...tested,
    results,
    counts: countResults(results),
    usage: options.usage?.report(),
    ...(stoppedBy && { stoppedBy }),
  };
  await saveRun(run, options.root);
  return { specs, run };
}
