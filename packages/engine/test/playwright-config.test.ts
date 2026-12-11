import { afterEach, describe, expect, it, vi } from 'vitest';

// The repo's real Playwright config, read fresh for each environment.
async function loadConfig() {
  vi.resetModules();
  return (await import('../../../playwright.config')).default;
}

describe('playwright.config', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('keeps no traces when the Vercel bypass secret is sent (traces record request headers)', async () => {
    vi.stubEnv('VERCEL_AUTOMATION_BYPASS_SECRET', 's3cret');
    const config = await loadConfig();
    expect(config.use?.extraHTTPHeaders).toMatchObject({ 'x-vercel-protection-bypass': 's3cret' });
    expect(config.use?.trace).toBe('off');
  });

  it('keeps traces of failed tests when no secret is sent', async () => {
    vi.stubEnv('VERCEL_AUTOMATION_BYPASS_SECRET', '');
    const config = await loadConfig();
    expect(config.use?.extraHTTPHeaders).toBeUndefined();
    expect(config.use?.trace).toBe('retain-on-failure');
  });
});
