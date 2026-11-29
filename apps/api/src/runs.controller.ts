import {
  ConflictException,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { findRepo, JobStore, RunStore, type Db, type RunListItem } from '@qa/db';
import { extractTestSource } from '@qa/engine';
import type { QaConfig } from '@qa/shared';
import type { FastifyReply } from 'fastify';
import { artifactPath } from './artifact-path';
import { SessionGuard, type AuthedRequest } from './auth/auth';
import { DB, RepoAccess } from './auth/repo-access';
import { API_ENV, type ApiEnv } from './env';

/** Injection token for qa.config.yaml (defaults and the Jira URL). */
export const QA_CONFIG = Symbol('QA_CONFIG');

const RESULTS = ['passed', 'real_bug', 'attention', 'running', 'crashed'] as const;
type ResultFilter = (typeof RESULTS)[number];

const summary = (run: RunListItem) => ({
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
});

/**
 * Runs for the dashboard (QA-23, QA-24): a filtered, paginated list, one run
 * with its results, and re-running it. Only runs of repos the user can reach
 * through the App are visible.
 */
@Controller('runs')
@UseGuards(SessionGuard)
export class RunsController {
  private readonly runs: RunStore;
  private readonly jobs: JobStore;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(RepoAccess) private readonly access: RepoAccess,
    @Inject(API_ENV) private readonly env: ApiEnv,
    @Inject(QA_CONFIG) private readonly config: QaConfig,
  ) {
    this.runs = new RunStore(db);
    this.jobs = new JobStore(db);
  }

  @Get()
  async list(
    @Req() request: AuthedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Query('repo') repo?: string,
    @Query('ticket') ticket?: string,
    @Query('result') result?: string,
    @Query('page') page?: string,
  ) {
    const repos = (await this.access.list(request, reply)).map((r) => r.fullName);
    const filter = RESULTS.includes(result as ResultFilter) ? (result as ResultFilter) : undefined;
    const found = this.runs.list({
      repos,
      ...(repo && { repo }),
      ...(ticket && { ticket }),
      ...(filter && { result: filter }),
      page: Number(page) || 1,
    });
    return { ...found, runs: found.runs.map(summary) };
  }

  @Get(':id')
  async detail(
    @Param('id', ParseIntPipe) id: number,
    @Req() request: AuthedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const run = await this.visibleRun(id, request, reply);
    const link = (screenshot: string) =>
      run.engineRunId ? artifactPath(this.env, run.engineRunId, screenshot) : undefined;

    return {
      ...summary(run),
      error: run.error,
      engineRunId: run.engineRunId,
      prUrl: `https://github.com/${run.repo}/pull/${run.pr}`,
      ticketUrl: `${this.config.jira.baseUrl}/browse/${run.ticket}`,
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

  /** Queues the same PR, commit and ticket again (QA-24). */
  @Post(':id/rerun')
  async rerun(
    @Param('id', ParseIntPipe) id: number,
    @Req() request: AuthedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<{ jobId: number }> {
    const run = await this.visibleRun(id, request, reply);
    const repo = findRepo(this.db, run.repo)!;
    if (!repo.enabled) {
      throw new ConflictException(`The agent is switched off for ${run.repo}; switch it on first`);
    }
    const job = this.jobs.add({
      repo: run.repo,
      pr: run.pr,
      sha: run.sha,
      ticket: run.ticket,
      installationId: repo.installationId,
    });
    return { jobId: job.id };
  }

  private async visibleRun(id: number, request: AuthedRequest, reply: FastifyReply) {
    const run = this.runs.get(id);
    const repos = (await this.access.list(request, reply)).map((r) => r.fullName);
    if (!run || !repos.includes(run.repo)) throw new NotFoundException(`Run ${id} not found`);
    return run;
  }
}
