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
import { RunStore, type Db } from '@qa/db';
import type { QaConfig } from '@qa/shared';
import type { FastifyReply } from 'fastify';
import { SessionGuard, type AuthedRequest } from './auth/auth';
import { DB, RepoAccess } from './auth/repo-access';
import { API_ENV, type ApiEnv } from './env';
import {
  isResultFilter,
  RepoSwitchedOffError,
  requeueRun,
  runDetail,
  runSummary,
} from './run-views';

/** Injection token for qa.config.yaml (defaults and the Jira URL). */
export const QA_CONFIG = Symbol('QA_CONFIG');

/**
 * Runs for the dashboard (QA-23, QA-24): a filtered, paginated list, one run
 * with its results, and re-running it. Only runs of repos the user can reach
 * through the App are visible.
 */
@Controller('runs')
@UseGuards(SessionGuard)
export class RunsController {
  private readonly runs: RunStore;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(RepoAccess) private readonly access: RepoAccess,
    @Inject(API_ENV) private readonly env: ApiEnv,
    @Inject(QA_CONFIG) private readonly config: QaConfig,
  ) {
    this.runs = new RunStore(db);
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
    const filter = isResultFilter(result) ? result : undefined;
    const found = this.runs.list({
      repos,
      ...(repo && { repo }),
      ...(ticket && { ticket }),
      ...(filter && { result: filter }),
      page: Number(page) || 1,
    });
    return { ...found, runs: found.runs.map(runSummary) };
  }

  @Get(':id')
  async detail(
    @Param('id', ParseIntPipe) id: number,
    @Req() request: AuthedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const run = await this.visibleRun(id, request, reply);
    return runDetail(run, { ...this.env, jiraBaseUrl: this.config.jira.baseUrl });
  }

  /** Queues the same PR, commit and ticket again (QA-24). */
  @Post(':id/rerun')
  async rerun(
    @Param('id', ParseIntPipe) id: number,
    @Req() request: AuthedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<{ jobId: number }> {
    const run = await this.visibleRun(id, request, reply);
    try {
      return requeueRun(this.db, run);
    } catch (error) {
      if (error instanceof RepoSwitchedOffError) throw new ConflictException(error.message);
      throw error;
    }
  }

  private async visibleRun(id: number, request: AuthedRequest, reply: FastifyReply) {
    const run = this.runs.get(id);
    const repos = (await this.access.list(request, reply)).map((r) => r.fullName);
    if (!run || !repos.includes(run.repo)) throw new NotFoundException(`Run ${id} not found`);
    return run;
  }
}
