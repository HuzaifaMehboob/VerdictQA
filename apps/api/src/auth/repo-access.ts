import { Inject, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { findRepos, type Db, type SessionStore } from '@qa/db';
import type { FastifyReply } from 'fastify';
import type { DashboardEnv } from '../env';
import { GitHubUnauthorizedError, GitHubUserApi } from '../github/user-api';
import {
  clearSessionCookie,
  DASHBOARD,
  SESSION_COOKIE,
  SESSIONS,
  type AuthedRequest,
} from './auth';

/** Injection token for the database. */
export const DB = Symbol('DB');

export interface RepoRow {
  fullName: string;
  private: boolean;
  /** The App installation (an account) the repo is reached through. */
  account: string;
  installationId: number;
  /** Whether the agent runs on this repo; off until switched on. */
  enabled: boolean;
}

const CACHE_MS = 60_000;

/**
 * Which repos a logged-in user can reach through the App's installations.
 * Every dashboard endpoint (repos, runs, settings) goes through this, so a
 * user only ever sees their own repos. Cached per session for a minute to
 * spare the GitHub API.
 */
@Injectable()
export class RepoAccess {
  private readonly cache = new Map<number, { at: number; repos: RepoRow[] }>();

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(GitHubUserApi) private readonly github: GitHubUserApi,
    @Inject(DASHBOARD) private readonly dashboard: DashboardEnv | null,
    @Inject(SESSIONS) private readonly sessions: SessionStore | null,
  ) {}

  /** All reachable repos, with their switch from the database. */
  async list(request: AuthedRequest, reply: FastifyReply): Promise<RepoRow[]> {
    const reachable = await this.reachable(request, reply);
    const stored = findRepos(
      this.db,
      reachable.map((r) => r.fullName),
    );
    return reachable.map((r) => ({
      ...r,
      enabled: stored.get(r.fullName)?.enabled ?? false,
    }));
  }

  /** One reachable repo, or 404 when the user cannot reach it through the App. */
  async require(request: AuthedRequest, reply: FastifyReply, fullName: string): Promise<RepoRow> {
    const repo = (await this.list(request, reply)).find(
      (r) => r.fullName.toLowerCase() === fullName.toLowerCase(),
    );
    if (!repo) throw new NotFoundException(`${fullName} is not available through the App`);
    return repo;
  }

  /** Forget the cached list, e.g. after switching a repo. */
  forget(request: AuthedRequest): void {
    this.cache.delete(request.session.id);
  }

  private async reachable(
    request: AuthedRequest,
    reply: FastifyReply,
  ): Promise<Omit<RepoRow, 'enabled'>[]> {
    const cached = this.cache.get(request.session.id);
    if (cached && Date.now() - cached.at < CACHE_MS) return cached.repos;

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
      const repos = perInstallation.flat().sort((a, b) => a.fullName.localeCompare(b.fullName));
      this.cache.set(request.session.id, { at: Date.now(), repos: repos as RepoRow[] });
      return repos;
    } catch (error) {
      if (!(error instanceof GitHubUnauthorizedError)) throw error;
      // The user's GitHub token expired or was revoked: end the session, ask to log in again.
      this.cache.delete(request.session.id);
      this.sessions?.delete(request.cookies?.[SESSION_COOKIE] ?? '');
      if (this.dashboard) clearSessionCookie(reply, this.dashboard);
      throw new UnauthorizedException('Your GitHub login expired; log in again');
    }
  }
}
