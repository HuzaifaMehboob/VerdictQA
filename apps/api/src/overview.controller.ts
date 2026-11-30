import { Controller, Get, Inject, Query, Req, Res, UseGuards } from '@nestjs/common';
import { overview, type Db } from '@qa/db';
import type { FastifyReply } from 'fastify';
import { SessionGuard, type AuthedRequest } from './auth/auth';
import { DB, RepoAccess } from './auth/repo-access';

/**
 * The dashboard's overview page: totals for the last `days` days (default
 * 30) against the period before, a daily series and the latest activity,
 * only for repos the user can reach through the App.
 */
@Controller('overview')
@UseGuards(SessionGuard)
export class OverviewController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(RepoAccess) private readonly access: RepoAccess,
  ) {}

  @Get()
  async get(
    @Req() request: AuthedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Query('days') days?: string,
  ) {
    const repos = (await this.access.list(request, reply)).map((r) => r.fullName);
    return overview(this.db, { repos, days: Number(days) || 30 });
  }
}
