import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import type { SessionStore } from '@qa/db';
import { findRepos, setRepoEnabled, type Db } from '@qa/db';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  clearSessionCookie,
  DASHBOARD,
  SessionGuard,
  SESSIONS,
  type AuthedRequest,
} from './auth/auth';
import type { DashboardEnv } from './env';
import { GitHubUnauthorizedError, GitHubUserApi } from './github/user-api';

/** Injection token for the database. */
export const DB = Symbol('DB');

export interface RepoRow {
  fullName: string;
  private: boolean;
  /** The App installation (an account) the repo is reached through. */
  account: string;
  installationId: number;
  /** Whether the agent runs on this repo; off until switched on here. */
  enabled: boolean;
}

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
    @Inject(GitHubUserApi) private readonly github: GitHubUserApi,
    @Inject(DASHBOARD) private readonly dashboard: DashboardEnv | null,
    @Inject(SESSIONS) private readonly sessions: SessionStore | null,
  ) {}

  @Get()
  async list(
    @Req() request: AuthedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<{ installUrl?: string; repos: RepoRow[] }> {
    const repos = await this.accessibleRepos(request, reply);
    const slug = this.dashboard?.appSlug;
    return {
      ...(slug && { installUrl: `https://github.com/apps/${slug}/installations/new` }),
      repos,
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
    if (!parsed.success)
      throw new BadRequestException('Send { "enabled": true } or { "enabled": false }');

    // Only repos the user can reach through the App may be switched.
    const repo = (await this.accessibleRepos(request, reply)).find(
      (r) => r.fullName.toLowerCase() === `${owner}/${name}`.toLowerCase(),
    );
    if (!repo) throw new NotFoundException(`${owner}/${name} is not available through the App`);

    setRepoEnabled(this.db, repo.fullName, repo.installationId, parsed.data.enabled);
    return { ...repo, enabled: parsed.data.enabled };
  }

  private async accessibleRepos(request: AuthedRequest, reply: FastifyReply): Promise<RepoRow[]> {
    const token = request.session.githubToken;
    try {
      const installations = await this.github.listInstallations(token);
      const perInstallation = await Promise.all(
        installations.map(async (installation) =>
          (await this.github.listInstallationRepos(token, installation.id)).map((repo) => ({
            fullName: repo.full_name,
            private: repo.private,
            account: installation.account.login,
            installationId: installation.id,
          })),
        ),
      );
      const rows = perInstallation.flat();
      const stored = findRepos(
        this.db,
        rows.map((r) => r.fullName),
      );
      return rows
        .map((r) => ({ ...r, enabled: stored.get(r.fullName)?.enabled ?? false }))
        .sort((a, b) => a.fullName.localeCompare(b.fullName));
    } catch (error) {
      if (!(error instanceof GitHubUnauthorizedError)) throw error;
      // The user's GitHub token expired or was revoked: end the session, ask to log in again.
      this.sessions?.delete(request.cookies?.['qa_session'] ?? '');
      if (this.dashboard) clearSessionCookie(reply, this.dashboard);
      throw new UnauthorizedException('Your GitHub login expired; log in again');
    }
  }
}
