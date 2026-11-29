import { describe, expect, it, vi } from 'vitest';
import { TargetError } from '../src/target';
import { assertNotBlockedByVercel, vercelBypassHeaders } from '../src/vercel';

const preview = 'https://verdictqa-git-demo-huzaifamehboobs-projects.vercel.app';
const bypass = { 'x-vercel-protection-bypass': 's3cret', 'x-vercel-set-bypass-cookie': 'true' };

const respond = (status: number, headers: Record<string, string> = {}) =>
  vi.fn<typeof fetch>(async () => new Response(null, { status, headers }));

const toVercelLogin = () =>
  respond(302, { location: `https://vercel.com/sso-api?url=${encodeURIComponent(preview)}` });

describe('vercelBypassHeaders', () => {
  it('builds the bypass headers from the secret, or none without it', () => {
    expect(vercelBypassHeaders({ VERCEL_AUTOMATION_BYPASS_SECRET: ' s3cret ' })).toEqual(bypass);
    expect(vercelBypassHeaders({})).toEqual({});
    expect(vercelBypassHeaders({ VERCEL_AUTOMATION_BYPASS_SECRET: '  ' })).toEqual({});
  });
});

describe('assertNotBlockedByVercel', () => {
  it('sends the headers and does not follow redirects', async () => {
    const fetch = respond(200);
    await assertNotBlockedByVercel(preview, { headers: bypass, fetch });
    expect(fetch.mock.calls[0]![1]).toMatchObject({ headers: bypass, redirect: 'manual' });
  });

  it('explains how to get through when the Vercel login is in front', async () => {
    const check = assertNotBlockedByVercel(preview, { fetch: toVercelLogin() });
    await expect(check).rejects.toBeInstanceOf(TargetError);
    await expect(assertNotBlockedByVercel(preview, { fetch: toVercelLogin() })).rejects.toThrow(
      /behind Vercel Deployment Protection.*VERCEL_AUTOMATION_BYPASS_SECRET=/,
    );
  });

  it('says the secret is wrong when it is set but still blocked', async () => {
    await expect(
      assertNotBlockedByVercel(preview, { headers: bypass, fetch: toVercelLogin() }),
    ).rejects.toThrow(/still behind .* although VERCEL_AUTOMATION_BYPASS_SECRET is set/);
  });

  it('treats a 401 as protection only when Vercel served it', async () => {
    await expect(
      assertNotBlockedByVercel(preview, { fetch: respond(401, { 'x-vercel-id': 'bom1::x' }) }),
    ).rejects.toThrow(TargetError);
    await expect(
      assertNotBlockedByVercel('https://staging.example.com', { fetch: respond(401) }),
    ).resolves.toBeUndefined();
  });

  it('lets normal redirects and unreachable apps through (Playwright may start the app)', async () => {
    await expect(
      assertNotBlockedByVercel(preview, { fetch: respond(302, { location: '/home' }) }),
    ).resolves.toBeUndefined();
    const down = vi.fn<typeof fetch>(async () => {
      throw new TypeError('fetch failed');
    });
    await expect(
      assertNotBlockedByVercel('http://localhost:5173', { fetch: down }),
    ).resolves.toBeUndefined();
  });
});
