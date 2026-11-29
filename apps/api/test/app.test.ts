import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Webhooks } from '@octokit/webhooks';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { parseApiEnv } from '../src/env';
import { RunQueue } from '../src/github/run-queue.service';

const secret = 'test-webhook-secret';
const signer = new Webhooks({ secret });

const labelled = JSON.stringify({
  action: 'labeled',
  label: { name: 'ready-for-qa' },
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
    app = await createApp(parseApiEnv({ GITHUB_WEBHOOK_SECRET: secret }), { logger: false });
    enqueue = vi.spyOn(app.get(RunQueue), 'enqueue');
  });
  beforeEach(() => {
    enqueue.mockClear();
  });
  afterAll(async () => {
    await app.close();
  });

  it('GET /health returns ok', async () => {
    const response = await app.inject({ method: 'GET', url: '/health' });
    expect(response.statusCode).toBe(200);
    expect(response.body).toBe('ok');
  });

  it('queues a run for a correctly signed ready-for-qa label event', async () => {
    const response = await deliver('pull_request', labelled, await signer.sign(labelled));
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      result: 'queue',
      detail: 'PD-12 for HuzaifaMehboob/VerdictQA#7',
    });
    expect(enqueue).toHaveBeenCalledWith({
      ticket: 'PD-12',
      repo: 'HuzaifaMehboob/VerdictQA',
      pr: 7,
      sha: 'abc123def456',
      trigger: 'labeled',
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
  it('defaults the port and requires the webhook secret', () => {
    expect(parseApiEnv({ GITHUB_WEBHOOK_SECRET: 's' })).toEqual({ port: 3000, webhookSecret: 's' });
    expect(() => parseApiEnv({})).toThrow(/GITHUB_WEBHOOK_SECRET: is not set/);
  });
});
