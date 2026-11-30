import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ClaudeError, type Ask } from './claude';
import { specPathFor } from './generate';
import { readSpecMeta } from './meta';
import { parsePlaywrightReport, type CriterionResult, type Triage } from './results';
import { runPaths, runPlaywright, type RunPlaywrightOptions } from './runner';
import { extractTestSource, replaceTestSource } from './spec';
import { criterionTag, type CriterionRef } from './tags';
import { triageFailure, TriageError } from './triage';
import { cachedTriage, failureKey, saveTriage, triageCachePath } from './triage-cache';
import { UsageLimitError } from './usage';

export interface TriageOptions {
  ask: Ask;
  /** `models.repair`. */
  model: string;
  baseUrl: string;
  /** Repo root: where playwright.config.ts is. */
  root: string;
  testsDir: string;
  /** The run's folder; reruns go in `<runDir>/repairs/<KEY>-<ID>/`. */
  runDir: string;
  /** Where triage verdicts are cached; defaults to next to each spec. */
  triageCacheDir?: string;
  /** Injected for tests. */
  runPlaywright?: (options: RunPlaywrightOptions) => Promise<unknown>;
  log?: (line: string) => void;
}

/**
 * Triages every failed criterion (QA-8). A real bug is recorded as is. A
 * broken test gets the repair model's fix and exactly one rerun: if it passes
 * the fix is kept, otherwise the original test is put back and the criterion
 * is reported as "test could not be repaired".
 *
 * When the usage cap is reached, triage stops making calls but keeps every
 * verdict it already has; the rest are marked as not triaged and `stoppedBy`
 * says why.
 */
export async function triageFailures(
  results: CriterionResult[],
  options: TriageOptions,
): Promise<{ results: CriterionResult[]; stoppedBy?: string }> {
  const triaged: CriterionResult[] = [];
  let stoppedBy: string | undefined;
  for (const result of results) {
    const ref =
      result.ticketKey && result.criterionId
        ? { ticketKey: result.ticketKey, criterionId: result.criterionId }
        : undefined;
    if (result.status !== 'fail' || !ref) {
      triaged.push(result);
      continue;
    }
    if (!stoppedBy) {
      try {
        triaged.push(await triageOne(result, ref, options));
        continue;
      } catch (error) {
        if (!(error instanceof UsageLimitError)) throw error;
        stoppedBy = error.message;
      }
    }
    triaged.push(withTriage(result, { verdict: 'unknown', reason: 'usage cap reached' }));
  }
  return { results: triaged, stoppedBy };
}

async function triageOne(
  result: CriterionResult,
  ref: CriterionRef,
  options: TriageOptions,
): Promise<CriterionResult> {
  const log = options.log ?? (() => {});
  const abs = (file: string) => path.join(options.root, file);
  const spec = specPathFor(options.testsDir, ref.ticketKey);
  const source = await readFile(spec, 'utf8');
  const meta = await readSpecMeta(spec);
  const screenshot = result.screenshots.map(abs).findLast((file) => existsSync(file));
  const tag = criterionTag(ref);
  const criterionText = meta?.criteria.find((c) => c.id === ref.criterionId)?.text ?? result.title;
  const testCode = extractTestSource(source, ref) ?? '(test source not found)';
  const errorDetails = result.errorContext
    ? await readErrorDetails(abs(result.errorContext))
    : (result.error ?? '');

  // The same failure as an earlier run: reuse its verdict, no model call.
  const key = failureKey({ testCode, criterion: criterionText, error: errorDetails });
  const cacheFile = triageCachePath(spec, options.triageCacheDir);
  const cached = await cachedTriage(cacheFile, ref.criterionId, key);
  if (cached) {
    log(`${tag} triage: ${cached.verdict} (same failure as an earlier run, no model call)`);
    return withTriage(result, cached);
  }

  let answer;
  try {
    answer = await triageFailure(
      {
        ticket: { key: ref.ticketKey, title: meta?.title ?? ref.ticketKey },
        criterion: { id: ref.criterionId, text: criterionText },
        baseUrl: options.baseUrl,
        testCode,
        errorDetails,
        screenshot,
      },
      { ask: options.ask, model: options.model },
    );
  } catch (error) {
    if (!(error instanceof TriageError || error instanceof ClaudeError)) throw error;
    return withTriage(result, { verdict: 'unknown', reason: error.message });
  }

  log(`${tag} triage: ${answer.verdict} — ${answer.reason}`);
  if (answer.verdict === 'real_bug' || !answer.fixedTest) {
    const triage: Triage = {
      verdict: answer.verdict,
      reason: answer.reason,
      ...(answer.verdict === 'broken_test' && { repaired: false }),
    };
    await saveTriage(cacheFile, ref.criterionId, key, triage);
    return withTriage(result, triage);
  }

  await writeFile(spec, await replaceTestSource(source, ref, answer.fixedTest, spec), 'utf8');
  const rerunDir = runPaths(
    path.join(options.runDir, 'repairs'),
    `${ref.ticketKey}-${ref.criterionId}`,
  );
  const report = await (options.runPlaywright ?? runPlaywright)({
    files: [spec],
    baseUrl: options.baseUrl,
    root: options.root,
    runDir: rerunDir,
    titleFilter: tag,
  });
  const rerun = parsePlaywrightReport(report, options.root).find(
    (r) => r.ticketKey === ref.ticketKey && r.criterionId === ref.criterionId,
  );

  if (rerun?.status === 'pass') {
    log(`${tag} repaired: the fixed test passes and was saved to ${path.basename(spec)}`);
    return withTriage(rerun, { verdict: 'broken_test', reason: answer.reason, repaired: true });
  }
  await writeFile(spec, source, 'utf8');
  log(`${tag} could not be repaired: the fixed test still fails, so the original was kept`);
  const triage: Triage = { verdict: 'broken_test', reason: answer.reason, repaired: false };
  await saveTriage(cacheFile, ref.criterionId, key, triage);
  return withTriage(result, triage);
}

function withTriage(result: CriterionResult, triage: Triage): CriterionResult {
  return { ...result, triage };
}

/** The "Error details" section of Playwright's error-context.md (error, call log, element snapshot). */
export async function readErrorDetails(file: string, maxLength = 4000): Promise<string> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    return '';
  }
  const heading = '# Error details';
  const start = text.indexOf(heading);
  if (start === -1) return text.trim().slice(0, maxLength);
  const rest = text.slice(start + heading.length);
  const end = rest.search(/^# /m);
  return (end === -1 ? rest : rest.slice(0, end)).trim().slice(0, maxLength);
}
