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
import { newRunId, runPaths, runPlaywright, type RunPlaywrightOptions } from './runner';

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
  await writeFile(paths.results, `${JSON.stringify(run, null, 2)}\n`, 'utf8');
  return run;
}

export interface PreparedSpec {
  key: string;
  file: string;
  /** True when the saved spec was reused without any AI call. */
  reused: boolean;
}

export interface RunTicketsOptions
  extends Omit<GenerateOptions, 'outDir'>, Omit<RunTestsOptions, 'files'> {
  /** Folder of generated specs, e.g. `<root>/tests/qa`. */
  testsDir: string;
  /** Regenerate every spec even when its ticket has not changed. */
  regenerate?: boolean;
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

export async function runTickets(
  keys: string[],
  options: RunTicketsOptions,
): Promise<{ specs: PreparedSpec[]; run: TestRun }> {
  const specs = await prepareSpecs(keys, options);
  const run = await runTests({ ...options, files: specs.map((spec) => spec.file) });
  return { specs, run };
}
