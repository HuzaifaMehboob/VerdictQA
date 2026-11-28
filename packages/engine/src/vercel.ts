import { TargetError } from './target';

/**
 * Vercel Deployment Protection puts a login in front of preview URLs. Tests
 * get through with a "Protection Bypass for Automation" secret, sent as a
 * header on every request:
 * https://vercel.com/docs/deployment-protection/methods-to-bypass-deployment-protection/protection-bypass-automation
 *
 * playwright.config.ts sends the same headers from the browser.
 */
export const VERCEL_BYPASS_ENV = 'VERCEL_AUTOMATION_BYPASS_SECRET';

export function vercelBypassHeaders(env: NodeJS.ProcessEnv): Record<string, string> {
  const secret = env[VERCEL_BYPASS_ENV]?.trim();
  return secret
    ? { 'x-vercel-protection-bypass': secret, 'x-vercel-set-bypass-cookie': 'true' }
    : {};
}

export interface ProtectionCheckOptions {
  headers?: Record<string, string>;
  fetch?: typeof fetch;
}

/**
 * Fails fast when Vercel's login is in front of the app, instead of letting
 * every test fail against the login page. Other problems (the app not being
 * up yet, for example) are left to Playwright, which may start it itself.
 */
export async function assertNotBlockedByVercel(
  baseUrl: string,
  { headers = {}, fetch: fetchFn = fetch }: ProtectionCheckOptions = {},
): Promise<void> {
  let response: Response;
  try {
    response = await fetchFn(baseUrl, {
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return;
  }

  const location = response.headers.get('location') ?? '';
  const toVercelLogin = /^https:\/\/vercel\.com\/(sso-api|login)/.test(location);
  const vercelUnauthorized = response.status === 401 && response.headers.has('x-vercel-id');
  if (!toVercelLogin && !vercelUnauthorized) return;

  const hasSecret = 'x-vercel-protection-bypass' in headers;
  throw new TargetError(
    hasSecret
      ? `${baseUrl} is still behind Vercel Deployment Protection although ${VERCEL_BYPASS_ENV} is set. ` +
          'Check the secret matches the one in Vercel → Settings → Deployment Protection → Protection Bypass for Automation.'
      : `${baseUrl} is behind Vercel Deployment Protection. In Vercel → Settings → Deployment Protection, ` +
          `create a "Protection Bypass for Automation" secret and put it in .env as ${VERCEL_BYPASS_ENV}=...`,
  );
}
