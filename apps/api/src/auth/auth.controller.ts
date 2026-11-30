import {
  Controller,
  Get,
  HttpCode,
  Inject,
  Logger,
  Post,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import type { SessionStore } from '@qa/db';
import { SESSION_MAX_AGE_SECONDS } from '@qa/db';
import { generateState, GitHub } from 'arctic';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { DashboardEnv } from '../env';
import { GitHubUserApi } from '../github/user-api';
import {
  clearSessionCookie,
  cookieOptions,
  DASHBOARD,
  SESSION_COOKIE,
  SessionGuard,
  SESSIONS,
  STATE_COOKIE,
  type AuthedRequest,
} from './auth';

/**
 * GitHub login for the dashboard (QA-21), through the GitHub App's OAuth
 * flow (Arctic). Only users who can access an installation of the App get a
 * session. The dashboard proxies /api/* here, so the callback URL is
 * <WEB_URL>/api/auth/github/callback.
 */
@Controller('auth')
export class AuthController {
  private readonly logger = new Logger(AuthController.name);

  constructor(
    @Inject(DASHBOARD) private readonly dashboard: DashboardEnv | null,
    @Inject(SESSIONS) private readonly sessions: SessionStore | null,
    @Inject(GitHubUserApi) private readonly github: GitHubUserApi,
  ) {}

  private configured(): { dashboard: DashboardEnv; sessions: SessionStore; oauth: GitHub } {
    if (!this.dashboard || !this.sessions) {
      throw new ServiceUnavailableException(
        'Dashboard login is not configured (set GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET and ENCRYPTION_KEY)',
      );
    }
    const { clientId, clientSecret, webUrl } = this.dashboard;
    const oauth = new GitHub(clientId, clientSecret, `${webUrl}/api/auth/github/callback`);
    return { dashboard: this.dashboard, sessions: this.sessions, oauth };
  }

  @Get('github/login')
  login(@Res() reply: FastifyReply): void {
    const { dashboard, oauth } = this.configured();
    const state = generateState();
    reply
      .setCookie(STATE_COOKIE, state, cookieOptions(dashboard, 600))
      .redirect(oauth.createAuthorizationURL(state, []).toString(), 302);
  }

  @Get('github/callback')
  async callback(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Req() request: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const { dashboard, sessions, oauth } = this.configured();
    const fail = (error: string) => {
      reply.clearCookie(STATE_COOKIE, cookieOptions(dashboard, 0));
      reply.redirect(`${dashboard.webUrl}/login?error=${error}`, 302);
    };

    const expected = request.cookies?.[STATE_COOKIE];
    if (!code || !state || !expected || state !== expected) return fail('state');

    let token: string;
    try {
      token = (await oauth.validateAuthorizationCode(code)).accessToken();
    } catch (error) {
      this.logger.warn(`GitHub login failed: ${(error as Error).message}`);
      return fail('github');
    }

    const user = await this.github.getUser(token);
    const installations = await this.github.listInstallations(token);
    if (installations.length === 0) {
      this.logger.warn(`Refused login for ${user.login}: no access to an installation of the App`);
      return fail('no-installation');
    }

    sessions.prune();
    const sessionToken = sessions.create(
      { githubUserId: user.id, login: user.login, avatarUrl: user.avatar_url },
      token,
    );
    this.logger.log(`${user.login} logged in (${installations.length} installation(s))`);
    reply
      .clearCookie(STATE_COOKIE, cookieOptions(dashboard, 0))
      .setCookie(SESSION_COOKIE, sessionToken, cookieOptions(dashboard, SESSION_MAX_AGE_SECONDS))
      .redirect(`${dashboard.webUrl}/overview`, 302);
  }

  @Post('logout')
  @HttpCode(204)
  logout(@Req() request: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply): void {
    const { dashboard, sessions } = this.configured();
    const token = request.cookies?.[SESSION_COOKIE];
    if (token) sessions.delete(token);
    clearSessionCookie(reply, dashboard);
  }

  @Get('me')
  @UseGuards(SessionGuard)
  me(@Req() request: AuthedRequest): { login: string; avatarUrl?: string } {
    const { login, avatarUrl } = request.session;
    return { login, ...(avatarUrl && { avatarUrl }) };
  }
}
