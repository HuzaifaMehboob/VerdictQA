import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Patch,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { setRepoEnabled, type Db } from '@qa/db';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { DASHBOARD, SessionGuard, type AuthedRequest } from './auth/auth';
import { DB, RepoAccess, type RepoRow } from './auth/repo-access';
import type { DashboardEnv } from './env';

export { DB, type RepoRow };

const toggleBody = z.object({ enabled: z.boolean() }).strict();

/**
 * The repos page (QA-22): every repo the logged-in user can reach through an
 * installation of the App, with its on/off switch from the database.
 */
@Controller('repos')
@UseGuards(SessionGuard)
export class ReposController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(RepoAccess) private readonly access: RepoAccess,
    @Inject(DASHBOARD) private readonly dashboard: DashboardEnv | null,
  ) {}

  @Get()
  async list(
    @Req() request: AuthedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<{ installUrl?: string; repos: RepoRow[] }> {
    const slug = this.dashboard?.appSlug;
    return {
      ...(slug && { installUrl: `https://github.com/apps/${slug}/installations/new` }),
      repos: await this.access.list(request, reply),
    };
  }

  @Patch(':owner/:name')
  async toggle(
    @Param('owner') owner: string,
    @Param('name') name: string,
    @Body() body: unknown,
    @Req() request: AuthedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<RepoRow> {
    const parsed = toggleBody.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException('Send { "enabled": true } or { "enabled": false }');
    }
    // Only repos the user can reach through the App may be switched.
    const repo = await this.access.require(request, reply, `${owner}/${name}`);
    setRepoEnabled(this.db, repo.fullName, repo.installationId, parsed.data.enabled);
    return { ...repo, enabled: parsed.data.enabled };
  }
}
