import { readFile } from 'node:fs/promises';
import { readSpecMeta, specPathFor, type TestRun } from '@qa/engine';
import type { FinishRunInput } from '@qa/db';

/**
 * Turns a finished engine run into the rows the database stores: one result
 * per criterion (with the criterion's own text from the spec's meta file when
 * there is one) and one artifact per screenshot or trace.
 */
export async function toFinishRunInput(
  run: TestRun,
  { testsDir, ticket }: { testsDir: string; ticket: string },
): Promise<FinishRunInput> {
  const spec = specPathFor(testsDir, ticket);
  const meta = await readSpecMeta(spec);
  const specSource = await readFile(spec, 'utf8').catch(() => undefined);
  const criterionText = new Map(meta?.criteria.map((c) => [c.id, c.text]));

  return {
    engineRunId: run.runId,
    ...(run.usage && {
      usage: {
        calls: run.usage.total.calls,
        tokens: run.usage.total.tokens,
        costUsd: run.usage.total.costUsd,
      },
      usageByStep: run.usage.byStep,
    }),
    ...(specSource && { specSource }),
    results: run.results.map((result) => ({
      ...(result.criterionId && { criterionId: result.criterionId }),
      text: (result.criterionId && criterionText.get(result.criterionId)) || result.title,
      status: result.status,
      ...(result.triage && {
        verdict: result.triage.verdict,
        reason: result.triage.reason,
        ...(result.triage.repaired !== undefined && { repaired: result.triage.repaired }),
      }),
      durationMs: result.durationMs,
      artifacts: [
        ...result.screenshots.map((path) => ({ type: 'screenshot' as const, path })),
        ...(result.trace ? [{ type: 'trace' as const, path: result.trace }] : []),
      ],
    })),
  };
}
