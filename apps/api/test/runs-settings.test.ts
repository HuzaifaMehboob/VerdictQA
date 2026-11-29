import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  JobStore,
  openDb,
  ReviewStore,
  RunStore,
  SessionStore,
  setRepoEnabled,
  type Db,
} from '@qa/db';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { parseApiEnv } from '../src/env';
import type { GitHubUserApi } from '../src/github/user-api';
import { testConfig } from './test-config';

const key = randomBytes(32);
const REPO = 'HuzaifaMehboob/VerdictQA';
const SPEC = [
  "test.describe('PD-2: Delete item', () => {",
  "  test('[PD-2#AC1] Delete opens a dialog', async ({ page }) => {",
  "    await page.goto('/');",
  '  });',
  '',
  "  test('[PD-2#AC4] Confirming removes the item', async ({ page }) => {",
  "    await page.goto('/');",
  '  });',
  '});',
  '',
].join('\n');

describe('runs and settings API', () => {
  let root: string;
  let db: Db;
  let app: NestFastifyApplication;
  let cookie: string;

  beforeEach(async () => {
    root = mkdtempSync(path.join(tmpdir(), 'qa-dash-'));
    mkdirSync(path.join(root, 'data', 'artifacts'), { recursive: true });
    db = openDb(':memory:');
    const token = new SessionStore(db, key).create({ githubUserId: 1, login: 'octo' }, 'ghu');
    cookie = `qa_session=${token}`;
    const github = {
      listInstallations: vi.fn(async () => [{ id: 7, account: { login: 'HuzaifaMehboob' } }]),
      listInstallationRepos: vi.fn(async () => [{ full_name: REPO, private: true }]),
    } as unknown as GitHubUserApi;
    const env = parseApiEnv(
      {
        GITHUB_WEBHOOK_SECRET: 'w',
        GITHUB_CLIENT_ID: 'id',
        GITHUB_CLIENT_SECRET: 's',
        ENCRYPTION_KEY: key.toString('hex'),
      },
      root,
    );
    app = await createApp(env, { logger: false, db, githubUser: github, config: testConfig });
  });
  afterEach(async () => {
    await app.close();
    db.$client.close();
    rmSync(root, { recursive: true, force: true });
  });

  const get = (url: string) => app.inject({ method: 'GET', url, headers: { cookie } });

  /** A finished run of REPO (1/2, a real bug) and a run of a repo the user cannot reach. */
  const seedRuns = () => {
    const runs = new RunStore(db);
    const id = runs.start({
      repo: REPO,
      installationId: 7,
      pr: 8,
      ticket: 'PD-2',
      sha: 'abc123',
      url: 'https://preview.vercel.app',
    });
    runs.finish(id, {
      engineRunId: '20270201-100000-abcd',
      usage: { calls: 1, tokens: 3500, costUsd: 0.016 },
      usageByStep: { repair: { calls: 1, tokens: 3500, costUsd: 0.016 } },
      specSource: SPEC,
      results: [
        {
          criterionId: 'AC1',
          text: 'Delete opens a dialog',
          status: 'pass',
          durationMs: 800,
          artifacts: [],
        },
        {
          criterionId: 'AC4',
          text: 'Confirming removes the item',
          status: 'fail',
          verdict: 'real_bug',
          reason: 'Still listed.',
          durationMs: 6000,
          artifacts: [
            {
              type: 'screenshot',
              path: 'data/artifacts/20270201-100000-abcd/artifacts/ac4/test-failed-1.png',
            },
            { type: 'trace', path: 'data/artifacts/20270201-100000-abcd/artifacts/ac4/trace.zip' },
          ],
        },
      ],
    });
    runs.start({
      repo: 'someone/private',
      installationId: 9,
      pr: 1,
      ticket: 'X-1',
      sha: 's',
      url: 'u',
    });
    return id;
  };

  describe('GET /runs', () => {
    it('lists only runs of reachable repos, with pass counts and usage', async () => {
      seedRuns();
      const response = await get('/runs');
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.total).toBe(1);
      expect(body.runs[0]).toMatchObject({
        repo: REPO,
        pr: 8,
        ticket: 'PD-2',
        status: 'finished',
        outcome: 'real_bug',
        passed: 1,
        total: 2,
        usage: { calls: 1, tokens: 3500, costUsd: 0.016 },
      });
    });

    it('filters by repo, ticket and result', async () => {
      seedRuns();
      expect((await get(`/runs?repo=${encodeURIComponent(REPO)}`)).json().total).toBe(1);
      expect((await get('/runs?ticket=pd-2')).json().total).toBe(1);
      expect((await get('/runs?ticket=PD-9')).json().total).toBe(0);
      expect((await get('/runs?result=real_bug')).json().total).toBe(1);
      expect((await get('/runs?result=passed')).json().total).toBe(0);
    });

    it('needs a session', async () => {
      expect((await app.inject({ method: 'GET', url: '/runs' })).statusCode).toBe(401);
    });
  });

  describe('GET /runs/:id', () => {
    it('returns results with screenshot links, test code, usage per step and links', async () => {
      const id = seedRuns();
      const body = (await get(`/runs/${id}`)).json();
      expect(body).toMatchObject({
        prUrl: `https://github.com/${REPO}/pull/8`,
        ticketUrl: 'https://example.atlassian.net/browse/PD-2',
        usageByStep: { repair: { calls: 1, tokens: 3500, costUsd: 0.016 } },
      });
      const [ac1, ac4] = body.results;
      expect(ac1.code).toBe(
        "test('[PD-2#AC1] Delete opens a dialog', async ({ page }) => {\n  await page.goto('/');\n});",
      );
      expect(ac4).toMatchObject({ verdict: 'real_bug', reason: 'Still listed.' });
      // Screenshots only (no traces), linked to GET /artifacts.
      expect(ac4.screenshots).toEqual([
        {
          path: 'data/artifacts/20270201-100000-abcd/artifacts/ac4/test-failed-1.png',
          url: '/artifacts/20270201-100000-abcd/artifacts/ac4/test-failed-1.png',
        },
      ]);
    });

    it('hides runs of repos the user cannot reach', async () => {
      seedRuns();
      expect((await get('/runs/2')).statusCode).toBe(404);
      expect((await get('/runs/999')).statusCode).toBe(404);
    });
  });

  describe('POST /runs/:id/rerun', () => {
    it('queues the same PR, commit and ticket again', async () => {
      const id = seedRuns();
      setRepoEnabled(db, REPO, 7, true);
      const response = await app.inject({
        method: 'POST',
        url: `/runs/${id}/rerun`,
        headers: { cookie },
      });
      expect(response.statusCode).toBe(201);
      const job = new JobStore(db).get(response.json().jobId);
      expect(job).toMatchObject({
        repo: REPO,
        pr: 8,
        sha: 'abc123',
        ticket: 'PD-2',
        status: 'queued',
      });
    });

    it('refuses while the repo is switched off', async () => {
      const id = seedRuns();
      const response = await app.inject({
        method: 'POST',
        url: `/runs/${id}/rerun`,
        headers: { cookie },
      });
      expect(response.statusCode).toBe(409);
      expect(response.json().message).toMatch(/switched off/);
    });
  });

  describe('GET /reviews', () => {
    it('lists reviews of reachable repos with their findings', async () => {
      const reviews = new ReviewStore(db);
      const { id } = reviews.add({ repo: REPO, pr: 8, installationId: 7, trigger: 'label' });
      reviews.takeNext();
      reviews.finish(id, {
        headSha: 'abc',
        summary: 'One bug.',
        reviewUrl: 'https://github.com/x/pull/8#pullrequestreview-1',
        confidence: 1,
        fileHashes: {},
        findings: [
          { path: 'a.js', line: 3, severity: 'P0', title: 'Bug', body: 'b', inline: true },
        ],
      });
      reviews.add({ repo: 'someone/private', pr: 1, installationId: 9, trigger: 'label' });

      const body = (await get('/reviews')).json();
      expect(body.total).toBe(1);
      expect(body.reviews[0]).toMatchObject({
        repo: REPO,
        pr: 8,
        confidence: 1,
        findings: [{ severity: 'P0', title: 'Bug' }],
      });
      expect((await app.inject({ method: 'GET', url: '/reviews' })).statusCode).toBe(401);
    });
  });

  describe('settings', () => {
    const url = `/repos/${REPO}/settings`;
    const valid = {
      models: { parse: 'haiku', plan: 'sonnet', repair: 'sonnet', summarize: 'haiku' },
      usage: { maxPerRun: 20 },
      target: {
        stagingUrl: 'https://staging.example.com',
        productionUrls: ['https://verdictqa.vercel.app'],
      },
      smoke: { pages: ['/'] },
    };

    it('starts from the qa.config.yaml defaults', async () => {
      expect((await get(url)).json()).toEqual({
        source: 'config',
        settings: {
          models: testConfig.models,
          usage: testConfig.usage,
          target: { productionUrls: ['https://verdictqa.vercel.app'] },
          smoke: { pages: ['/'] },
          review: testConfig.review,
        },
      });
    });

    it('saves valid settings for the repo and can reset them', async () => {
      const saved = await app.inject({ method: 'PUT', url, headers: { cookie }, payload: valid });
      expect(saved.statusCode).toBe(200);
      expect(saved.json()).toMatchObject({
        source: 'repo',
        settings: { ...valid, review: testConfig.review },
        updatedBy: 'octo',
      });
      expect((await get(url)).json().settings.models.plan).toBe('sonnet');

      const reset = await app.inject({ method: 'DELETE', url, headers: { cookie } });
      expect(reset.statusCode).toBe(204);
      expect((await get(url)).json().source).toBe('config');
    });

    it('rejects invalid settings with a message per field, and cannot allow production', async () => {
      const bad = await app.inject({
        method: 'PUT',
        url,
        headers: { cookie },
        payload: {
          ...valid,
          usage: { maxPerRun: 0 },
          target: { ...valid.target, stagingUrl: 'nope' },
        },
      });
      expect(bad.statusCode).toBe(400);
      expect(bad.json().errors).toEqual({
        'usage.maxPerRun': 'must be at least 1',
        'target.stagingUrl': 'must be an http(s) URL',
      });
      const sneaky = await app.inject({
        method: 'PUT',
        url,
        headers: { cookie },
        payload: { ...valid, target: { ...valid.target, allowProduction: true } },
      });
      expect(sneaky.statusCode).toBe(400);
    });

    it('refuses repos the user cannot reach', async () => {
      expect((await get('/repos/someone/private/settings')).statusCode).toBe(404);
    });
  });
});
