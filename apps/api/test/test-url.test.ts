import { describe, expect, it, vi } from 'vitest';
import { findPreviewUrl, resolveTestUrl } from '../src/worker/test-url';

const vercel = { token: 'tok', project: 'verdictqa', team: 'my-team' };
const sha = 'abc123def4567890';
const target = {
  stagingUrl: 'https://verdictqa.vercel.app',
  productionUrls: [],
  allowProduction: false,
};

/** A Vercel API stand-in that returns these deployment lists, one per call. */
const vercelReturning = (...pages: object[][]) => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  for (const deployments of pages) fetch.mockResolvedValueOnce(Response.json({ deployments }));
  return fetch;
};

const deployment = (state: string, commit = sha) => ({
  url: `verdictqa-${state.toLowerCase()}.vercel.app`,
  readyState: state,
  meta: { githubCommitSha: commit },
});

const noWait = { sleep: async () => {}, pollMs: 1, waitMs: 1000 };

describe('findPreviewUrl', () => {
  it("returns the ready deployment of the PR's commit", async () => {
    const fetch = vercelReturning([deployment('READY', 'other-commit'), deployment('READY')]);
    expect(await findPreviewUrl(sha, vercel, { fetch, ...noWait })).toBe(
      'https://verdictqa-ready.vercel.app',
    );
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toBe(
      `https://api.vercel.com/v6/deployments?projectId=verdictqa&sha=${sha}&slug=my-team`,
    );
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer tok');
  });

  it('waits while the deployment is missing or building', async () => {
    const fetch = vercelReturning([], [deployment('BUILDING')], [deployment('READY')]);
    const sleep = vi.fn(async () => {});
    expect(await findPreviewUrl(sha, vercel, { fetch, ...noWait, sleep })).toBe(
      'https://verdictqa-ready.vercel.app',
    );
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it('gives up on a failed deployment, or when waiting runs out', async () => {
    expect(
      await findPreviewUrl(sha, vercel, {
        fetch: vercelReturning([deployment('ERROR')]),
        ...noWait,
      }),
    ).toBeUndefined();
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ deployments: [] }));
    expect(await findPreviewUrl(sha, vercel, { fetch, ...noWait, waitMs: 0 })).toBeUndefined();
  });

  it('reports a Vercel API error', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response('', { status: 403 }));
    await expect(findPreviewUrl(sha, vercel, { fetch, ...noWait })).rejects.toThrow(
      /Vercel API returned 403/,
    );
  });
});

describe('resolveTestUrl', () => {
  it('prefers the preview, then falls back to the staging URL', async () => {
    const preview = await resolveTestUrl(
      sha,
      { vercel, target },
      {
        fetch: vercelReturning([deployment('READY')]),
        ...noWait,
      },
    );
    expect(preview).toEqual({ url: 'https://verdictqa-ready.vercel.app', source: 'preview' });

    expect(await resolveTestUrl(sha, { target })).toEqual({
      url: 'https://verdictqa.vercel.app',
      source: 'staging',
    });
  });

  it('skips when there is no URL at all', async () => {
    expect(
      await resolveTestUrl(sha, { target: { productionUrls: [], allowProduction: false } }),
    ).toEqual({
      skip: expect.stringMatching(/no test URL/),
    });
  });

  it('skips a preview listed in target.productionUrls', async () => {
    const fetch = vercelReturning([deployment('READY')]);
    const result = await resolveTestUrl(
      sha,
      { vercel, target: { ...target, productionUrls: ['https://verdictqa-ready.vercel.app'] } },
      { fetch, ...noWait },
    );
    expect(result).toEqual({ skip: expect.stringMatching(/it is a production URL/) });
  });

  it('skips a production URL unless allowProduction is set', async () => {
    const production = {
      stagingUrl: 'https://example.com',
      productionUrls: [],
      allowProduction: false,
    };
    // stagingUrl itself is always allowed, so check a preview that is not a safe target.
    const fetch = vercelReturning([{ ...deployment('READY'), url: 'shop.example.com' }]);
    const result = await resolveTestUrl(sha, { vercel, target: production }, { fetch, ...noWait });
    expect(result).toEqual({ skip: expect.stringMatching(/Refusing to run tests against/) });
  });
});
