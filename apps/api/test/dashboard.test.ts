import { randomBytes } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { findRepo, openDb, RunStore, SessionStore, setRepoEnabled, type Db } from '@qa/db';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { parseApiEnv } from '../src/env';
import { GitHubUnauthorizedError, type GitHubUserApi } from '../src/github/user-api';
import { testConfig } from './test-config';

const key = randomBytes(32);
const env = parseApiEnv(
  {
    GITHUB_WEBHOOK_SECRET: 'w',
    GITHUB_CLIENT_ID: 'Iv1.client',
    GITHUB_CLIENT_SECRET: 'client-secret',
    GITHUB_APP_SLUG: 'verdictqa-dev',
    ENCRYPTION_KEY: key.toString('hex'),
  },
  '/repo',
);

/** A GitHub stand-in: one user who can reach two repos through one installation. */
function fakeGitHub(overrides: Partial<GitHubUserApi> = {}): GitHubUserApi {
  return {
    getUser: vi.fn(async () => ({ id: 42, login: 'octo', avatar_url: 'https://avatars/octo' })),
    listInstallations: vi.fn(async () => [{ id: 7, account: { login: 'HuzaifaMehboob' } }]),
    listInstallationRepos: vi.fn(async () => [
      { full_name: 'HuzaifaMehboob/VerdictQA', private: true },
      { full_name: 'HuzaifaMehboob/another', private: false },
    ]),
    ...overrides,
  } as unknown as GitHubUserApi;
}

describe('dashboard API', () => {
  let db: Db;
  let app: NestFastifyApplication;
  let github: GitHubUserApi;
  let cookie: string;

  const start = async (gh = fakeGitHub()) => {
    github = gh;
    app = await createApp(env, { logger: false, db, githubUser: github, config: testConfig });
  };

  beforeEach(() => {
    db = openDb(':memory:');
    cookie = `qa_session=${new SessionStore(db, key).create({ githubUserId: 42, login: 'octo' }, 'ghu_token')}`;
  });
  afterEach(async () => {
    await app?.close();
    db.$client.close();
  });

  describe('protection', () => {
    it.each(['/auth/me', '/repos', '/overview', '/meta'])(
      '%s answers 401 without a session',
      async (url) => {
        await start();
        expect((await app.inject({ method: 'GET', url })).statusCode).toBe(401);
        expect(
          (await app.inject({ method: 'GET', url, headers: { cookie: 'qa_session=forged' } }))
            .statusCode,
        ).toBe(401);
      },
    );

    it('keeps /health public', async () => {
      await start();
      expect((await app.inject({ method: 'GET', url: '/health' })).statusCode).toBe(200);
    });

    it('returns the logged-in user, without any token', async () => {
      await start();
      const response = await app.inject({ method: 'GET', url: '/auth/me', headers: { cookie } });
      expect(response.json()).toEqual({ login: 'octo' });
      expect(response.body).not.toContain('ghu_token');
    });
  });

  describe('login', () => {
    it('redirects to GitHub with a state that is also set as an httpOnly cookie', async () => {
      await start();
      const response = await app.inject({ method: 'GET', url: '/auth/github/login' });
      expect(response.statusCode).toBe(302);
      const location = new URL(response.headers.location as string);
      expect(location.origin + location.pathname).toBe('https://github.com/login/oauth/authorize');
      expect(location.searchParams.get('client_id')).toBe('Iv1.client');
      expect(location.searchParams.get('redirect_uri')).toBe(
        'http://localhost:3001/api/auth/github/callback',
      );
      const setCookie = String(response.headers['set-cookie']);
      expect(setCookie).toContain(`qa_oauth_state=${location.searchParams.get('state')}`);
      expect(setCookie).toMatch(/HttpOnly/i);
      expect(setCookie).toMatch(/SameSite=Lax/i);
    });

    it('refuses a callback whose state does not match the cookie', async () => {
      await start();
      const response = await app.inject({
        method: 'GET',
        url: '/auth/github/callback?code=c&state=evil',
        headers: { cookie: 'qa_oauth_state=expected' },
      });
      expect(response.statusCode).toBe(302);
      expect(response.headers.location).toBe('http://localhost:3001/login?error=state');
    });

    it('logout deletes the session and clears the cookie', async () => {
      await start();
      const response = await app.inject({
        method: 'POST',
        url: '/auth/logout',
        headers: { cookie },
      });
      expect(response.statusCode).toBe(204);
      expect(String(response.headers['set-cookie'])).toMatch(/qa_session=;/);
      expect(
        (await app.inject({ method: 'GET', url: '/auth/me', headers: { cookie } })).statusCode,
      ).toBe(401);
    });
  });

  describe('meta', () => {
    it('tells the dashboard what one credit is worth', async () => {
      await start();
      const response = await app.inject({ method: 'GET', url: '/meta', headers: { cookie } });
      expect(response.json()).toEqual({ creditValueUsd: testConfig.credits.valueUsd });
    });
  });

  describe('overview', () => {
    it("counts only the user's repos, for the requested number of days", async () => {
      const runs = new RunStore(db);
      const run = { installationId: 7, ticket: 'PD-2', sha: 'abc', url: 'https://p.example' };
      runs.start({ ...run, repo: 'HuzaifaMehboob/VerdictQA', pr: 8 });
      runs.start({ ...run, repo: 'someone/else', pr: 1 });
      await start();
      const response = await app.inject({
        method: 'GET',
        url: '/overview?days=7',
        headers: { cookie },
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.days).toBe(7);
      expect(body.daily).toHaveLength(7);
      expect(body.current).toMatchObject({ runs: 1, prsTested: 1 });
      expect(body.recent).toEqual([
        expect.objectContaining({ repo: 'HuzaifaMehboob/VerdictQA', pr: 8 }),
      ]);
    });
  });

  describe('repos', () => {
    it("lists the user's repos with their switch (off by default) and the install link", async () => {
      setRepoEnabled(db, 'HuzaifaMehboob/another', 7, true);
      await start();
      const response = await app.inject({ method: 'GET', url: '/repos', headers: { cookie } });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        installUrl: 'https://github.com/apps/verdictqa-dev/installations/new',
        repos: [
          {
            fullName: 'HuzaifaMehboob/another',
            private: false,
            account: 'HuzaifaMehboob',
            installationId: 7,
            enabled: true,
          },
          {
            fullName: 'HuzaifaMehboob/VerdictQA',
            private: true,
            account: 'HuzaifaMehboob',
            installationId: 7,
            enabled: false,
          },
        ],
      });
      expect(github.listInstallations).toHaveBeenCalledWith('ghu_token');
    });

    it('switches a repo on and off', async () => {
      await start();
      const on = await app.inject({
        method: 'PATCH',
        url: '/repos/HuzaifaMehboob/VerdictQA',
        headers: { cookie },
        payload: { enabled: true },
      });
      expect(on.json()).toMatchObject({ fullName: 'HuzaifaMehboob/VerdictQA', enabled: true });
      expect(findRepo(db, 'HuzaifaMehboob/VerdictQA')).toMatchObject({
        enabled: true,
        installationId: 7,
      });

      await app.inject({
        method: 'PATCH',
        url: '/repos/HuzaifaMehboob/VerdictQA',
        headers: { cookie },
        payload: { enabled: false },
      });
      expect(findRepo(db, 'HuzaifaMehboob/VerdictQA')!.enabled).toBe(false);
    });

    it('refuses repos the user cannot reach and bad bodies', async () => {
      await start();
      const other = await app.inject({
        method: 'PATCH',
        url: '/repos/someone/else',
        headers: { cookie },
        payload: { enabled: true },
      });
      expect(other.statusCode).toBe(404);
      const bad = await app.inject({
        method: 'PATCH',
        url: '/repos/HuzaifaMehboob/VerdictQA',
        headers: { cookie },
        payload: { enabled: 'yes' },
      });
      expect(bad.statusCode).toBe(400);
    });

    it('ends the session when the GitHub token no longer works', async () => {
      await start(
        fakeGitHub({
          listInstallations: vi.fn(async () => {
            throw new GitHubUnauthorizedError('expired');
          }),
        }),
      );
      const response = await app.inject({ method: 'GET', url: '/repos', headers: { cookie } });
      expect(response.statusCode).toBe(401);
      expect(
        (await app.inject({ method: 'GET', url: '/auth/me', headers: { cookie } })).statusCode,
      ).toBe(401);
    });
  });
});

describe('without dashboard settings', () => {
  it('still serves webhooks and health, and says login is not configured', async () => {
    const db = openDb(':memory:');
    const app = await createApp(parseApiEnv({ GITHUB_WEBHOOK_SECRET: 'w' }, '/repo'), {
      logger: false,
      config: testConfig,
      db,
    });
    expect((await app.inject({ method: 'GET', url: '/health' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/auth/github/login' })).statusCode).toBe(503);
    expect((await app.inject({ method: 'GET', url: '/repos' })).statusCode).toBe(401);
    await app.close();
    db.$client.close();
  });
});
