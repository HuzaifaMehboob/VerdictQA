import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Webhooks } from '@octokit/webhooks';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { parseApiEnv } from '../src/env';
import { RunQueue } from '../src/github/run-queue.service';
import { testConfig } from './test-config';
import { JobStore, openDb, ReviewStore } from '@qa/db';

const secret = 'test-webhook-secret';
const RUN_ID = '20270118-100000-abcd';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const signer = new Webhooks({ secret });

const labelled = JSON.stringify({
  action: 'labeled',
  label: { name: 'ready-for-qa' },
  installation: { id: 4242 },
  repository: { full_name: 'HuzaifaMehboob/VerdictQA' },
  pull_request: {
    number: 7,
    title: 'Add item',
    head: { ref: 'feature/PD-12-add-item', sha: 'abc123def456' },
    labels: [{ name: 'ready-for-qa' }],
  },
});

describe('API', () => {
  let app: NestFastifyApplication;
  let enqueue: ReturnType<typeof vi.spyOn>;
  let store: JobStore;
  let artifactsDir: string;

  const deliver = async (event: string, body: string, signature?: string) =>
    app.inject({
      method: 'POST',
      url: '/webhooks/github',
      headers: {
        'content-type': 'application/json',
        'x-github-event': event,
        ...(signature !== undefined && { 'x-hub-signature-256': signature }),
      },
      payload: body,
    });

  beforeAll(async () => {
    const db = openDb(':memory:');
    artifactsDir = mkdtempSync(path.join(tmpdir(), 'qa-artifacts-'));
    const runFolder = path.join(artifactsDir, RUN_ID, 'artifacts', 'pd2-ac4');
    mkdirSync(runFolder, { recursive: true });
    writeFileSync(path.join(runFolder, 'test-failed-1.png'), PNG);
    writeFileSync(path.join(runFolder, 'trace.zip'), 'secret headers');
    app = await createApp(
      parseApiEnv({ GITHUB_WEBHOOK_SECRET: secret, QA_ARTIFACTS_DIR: artifactsDir }, '/repo'),
      {
        logger: false,
        db,
        config: testConfig,
      },
    );
    store = app.get(JobStore);
    enqueue = vi.spyOn(app.get(RunQueue), 'enqueue');
  });
  beforeEach(() => {
    enqueue.mockClear();
  });
  afterAll(async () => {
    await app.close();
    rmSync(artifactsDir, { recursive: true, force: true });
  });

  it('GET /health returns ok', async () => {
    const response = await app.inject({ method: 'GET', url: '/health' });
    expect(response.statusCode).toBe(200);
    expect(response.body).toBe('ok');
  });

  it('stores a job for a correctly signed ready-for-qa label event', async () => {
    const response = await deliver('pull_request', labelled, await signer.sign(labelled));
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      result: 'queue',
      detail: 'job 1: PD-12 for HuzaifaMehboob/VerdictQA#7',
    });
    expect(enqueue).toHaveBeenCalledOnce();
    expect(store.get(1)).toMatchObject({
      ticket: 'PD-12',
      repo: 'HuzaifaMehboob/VerdictQA',
      pr: 7,
      sha: 'abc123def456',
      installationId: 4242,
      status: 'queued',
      attempts: 0,
    });
  });

  it('stores a code review for a signed "@verdictqa review" PR comment', async () => {
    const comment = JSON.stringify({
      action: 'created',
      installation: { id: 4242 },
      repository: { full_name: 'HuzaifaMehboob/VerdictQA' },
      issue: { number: 7, pull_request: { url: 'https://api.github.com/x' } },
      comment: { body: '@verdictqa review', user: { type: 'User' }, author_association: 'OWNER' },
    });
    const response = await deliver('issue_comment', comment, await signer.sign(comment));
    expect(response.json()).toEqual({
      result: 'review',
      detail: 'review 1 for HuzaifaMehboob/VerdictQA#7',
    });
    expect(app.get(ReviewStore).get(1)).toMatchObject({
      repo: 'HuzaifaMehboob/VerdictQA',
      pr: 7,
      trigger: 'comment',
      status: 'queued',
    });
  });

  it.each([
    ['no signature', undefined],
    ['a wrong signature', 'sha256=0000'],
    ['a signature made with another secret', 'other'],
  ])('rejects a request with %s', async (_label, signature) => {
    const value =
      signature === 'other' ? await new Webhooks({ secret: 'nope' }).sign(labelled) : signature;
    const response = await deliver('pull_request', labelled, value);
    expect(response.statusCode).toBe(401);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('rejects a body changed after signing', async () => {
    const signature = await signer.sign(labelled);
    const tampered = labelled.replace('PD-12', 'PD-99');
    expect((await deliver('pull_request', tampered, signature)).statusCode).toBe(401);
  });

  it('serves a run screenshot as an image', async () => {
    const response = await app.inject({
      method: 'GET',
      url: `/artifacts/${RUN_ID}/artifacts/pd2-ac4/test-failed-1.png`,
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('image/png');
    expect(response.rawPayload.equals(PNG)).toBe(true);
  });

  it.each([
    ['a trace (it can hold secrets)', `/artifacts/${RUN_ID}/artifacts/pd2-ac4/trace.zip`],
    ['the results file', `/artifacts/${RUN_ID}/results.json`],
    ['a ../ path', `/artifacts/${RUN_ID}/..%2F..%2Fsecret.png`],
    ['an encoded ../ path', `/artifacts/${RUN_ID}/%2e%2e/%2e%2e/x.png`],
    ['a bad run id', '/artifacts/..%2Fother/test.png'],
    ['a missing file', `/artifacts/${RUN_ID}/nope.png`],
  ])('refuses %s with 404', async (_label, url) => {
    expect((await app.inject({ method: 'GET', url })).statusCode).toBe(404);
  });

  it('answers ping and ignores other events', async () => {
    const ping = JSON.stringify({ zen: 'Keep it simple.' });
    expect((await deliver('ping', ping, await signer.sign(ping))).json()).toEqual({
      result: 'pong',
    });
    const push = JSON.stringify({ ref: 'refs/heads/main' });
    expect((await deliver('push', push, await signer.sign(push))).json()).toMatchObject({
      result: 'ignore',
    });
    expect(enqueue).not.toHaveBeenCalled();
  });
});

describe('parseApiEnv', () => {
  it('defaults the port and database, and requires the webhook secret', () => {
    const root = path.resolve('/repo');
    expect(parseApiEnv({ GITHUB_WEBHOOK_SECRET: 's' }, root)).toEqual({
      port: 3000,
      host: '127.0.0.1',
      root,
      webhookSecret: 's',
      dbPath: path.join(root, 'data', 'qa.db'),
      artifactsDir: path.join(root, 'data', 'artifacts'),
    });
    expect(() => parseApiEnv({}, root)).toThrow(/GITHUB_WEBHOOK_SECRET: is not set/);
  });
});
