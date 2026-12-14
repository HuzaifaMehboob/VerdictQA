import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { secretMasker } from '@qa/shared';
import { childEnv, runProcess, type ProcessRunner } from './process';

export class RunError extends Error {
  override name = 'RunError';
}

/** A sortable, unique run id such as `20261214-103000-a1b2`. */
export function newRunId(now: Date = new Date()): string {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  return `${stamp}-${randomBytes(2).toString('hex')}`;
}

/** Where one run's files go: `<runsDir>/<runId>/{playwright.json, results.json, artifacts/}`. */
export function runPaths(runsDir: string, runId: string) {
  const dir = path.join(runsDir, runId);
  return {
    dir,
    report: path.join(dir, 'playwright.json'),
    results: path.join(dir, 'results.json'),
    artifacts: path.join(dir, 'artifacts'),
  };
}

export interface RunPlaywrightOptions {
  /** Spec files to run. */
  files: string[];
  /** The app under test, passed to playwright.config.ts as BASE_URL. */
  baseUrl: string;
  /** Repo root: where playwright.config.ts is. */
  root: string;
  runDir: ReturnType<typeof runPaths>;
  /** Only run tests whose title contains this text (e.g. one criterion's tag). */
  titleFilter?: string;
  /** Injected for tests. */
  run?: ProcessRunner;
  timeoutMs?: number;
}

/**
 * Runs `playwright test <files> --reporter=json` from the repo root. The JSON
 * report, screenshots and traces go into the run folder. A failing test is a
 * normal outcome; only a run that produces no report is an error.
 */
export async function runPlaywright(options: RunPlaywrightOptions): Promise<unknown> {
  const { runDir, root } = options;
  await mkdir(runDir.dir, { recursive: true });

  const cli = createRequire(import.meta.url).resolve('@playwright/test/cli');
  // testDir is the specs' folder (QA_TESTS_DIR below), and Playwright treats file
  // arguments as regexes matched inside it, so pass each escaped file name.
  const files = options.files.map((file) => escapeRegExp(path.basename(file)));
  const output = await (options.run ?? runProcess)(
    process.execPath,
    [
      cli,
      'test',
      ...files,
      '--reporter=json',
      `--output=${runDir.artifacts}`,
      ...(options.titleFilter ? [`--grep=${escapeRegExp(options.titleFilter)}`] : []),
    ],
    {
      cwd: root,
      timeoutMs: options.timeoutMs ?? 15 * 60_000,
      env: {
        // Model-written tests run here: give them what playwright.config.ts reads, no other secrets.
        ...childEnv(
          (name) =>
            name === 'VERCEL_AUTOMATION_BYPASS_SECRET' ||
            name === 'CI' ||
            name.startsWith('PLAYWRIGHT_'),
        ),
        BASE_URL: options.baseUrl,
        // Playwright only runs files inside its testDir; specs may live outside tests/qa
        // (e.g. a worker's per-job copy), so point testDir at their folder.
        ...(options.files[0] && { QA_TESTS_DIR: path.dirname(path.resolve(options.files[0])) }),
        PLAYWRIGHT_JSON_OUTPUT_NAME: runDir.report,
        FORCE_COLOR: '0',
      },
    },
  );

  if (!existsSync(runDir.report)) {
    const detail = (output.stderr || output.stdout).trim().slice(-1500);
    throw new RunError(
      `Playwright exited with code ${output.code} and wrote no report.${detail ? `\n${detail}` : ''}`,
    );
  }
  // Playwright copies its whole config into the report, including extraHTTPHeaders
  // (the Vercel bypass secret). Mask secrets before the report is kept or read.
  const report = secretMasker(process.env)(await readFile(runDir.report, 'utf8'));
  await writeFile(runDir.report, report, 'utf8');
  return JSON.parse(report);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
