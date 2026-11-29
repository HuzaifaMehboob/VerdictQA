import { findRepo, JobStore, type Db, type RunListItem, type RunRecord } from '@qa/db';
import { extractTestSource } from '@qa/engine';
import { artifactPath } from './artifact-path';

/**
 * How runs are shown and re-run, shared by the dashboard API
 * (runs.controller.ts) and the MCP server (mcp.ts).
 */

export const RESULT_FILTERS = ['passed', 'real_bug', 'attention', 'running', 'crashed'] as const;
export type ResultFilter = (typeof RESULT_FILTERS)[number];

export const isResultFilter = (value: unknown): value is ResultFilter =>
  RESULT_FILTERS.includes(value as ResultFilter);

export function runSummary(run: RunListItem) {
  return {
    id: run.id,
    repo: run.repo,
    pr: run.pr,
    ticket: run.ticket,
    sha: run.sha,
    url: run.url,
    status: run.status,
    outcome: run.outcome,
    passed: run.passed,
    total: run.total,
    usage:
      run.usageCalls === null
        ? null
        : { calls: run.usageCalls, tokens: run.usageTokens, costUsd: run.usageCostUsd },
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
  };
}

export interface RunDetailContext {
  /** The repo root; stored artifact paths are relative to it. */
  root: string;
  artifactsDir: string;
  /** qa.config.yaml's jira.baseUrl, for the ticket link. */
  jiraBaseUrl: string;
}

/** One run with its results: verdicts, reasons, screenshot links and each criterion's test. */
export function runDetail(run: RunRecord, context: RunDetailContext) {
  const link = (screenshot: string) =>
    run.engineRunId ? artifactPath(context, run.engineRunId, screenshot) : undefined;

  return {
    ...runSummary(run),
    error: run.error,
    engineRunId: run.engineRunId,
    prUrl: `https://github.com/${run.repo}/pull/${run.pr}`,
    ticketUrl: `${context.jiraBaseUrl}/browse/${run.ticket}`,
    usageByStep: run.usageByStep ?? null,
    results: run.results.map((result) => ({
      criterionId: result.criterionId,
      text: result.text,
      status: result.status,
      verdict: result.verdict,
      reason: result.reason,
      repaired: result.repaired,
      durationMs: result.durationMs,
      screenshots: result.artifacts
        .filter((a) => a.type === 'screenshot')
        .map((a) => ({ path: a.path, url: link(a.path) ?? null })),
      code:
        run.specSource && result.criterionId
          ? (extractTestSource(run.specSource, {
              ticketKey: run.ticket,
              criterionId: result.criterionId,
            }) ?? null)
          : null,
    })),
  };
}

export class RepoSwitchedOffError extends Error {
  override name = 'RepoSwitchedOffError';
}

/** Queues the same PR, commit and ticket again (QA-24). Refused while the repo is switched off. */
export function requeueRun(db: Db, run: RunRecord): { jobId: number } {
  const repo = findRepo(db, run.repo);
  if (!repo?.enabled) {
    throw new RepoSwitchedOffError(`The agent is switched off for ${run.repo}; switch it on first`);
  }
  const job = new JobStore(db).add({
    repo: run.repo,
    pr: run.pr,
    sha: run.sha,
    ticket: run.ticket,
    installationId: repo.installationId,
  });
  return { jobId: job.id };
}
