import type { QaConfig } from '@qa/shared';

export class TargetError extends Error {
  override name = 'TargetError';
}

/**
 * Generated tests create and delete data, so they only run against a safe
 * target: localhost, the configured staging URL, or a Vercel deployment
 * (previews live on *.vercel.app). Anything else needs
 * `target.allowProduction: true`.
 */
export function assertSafeTarget(baseUrl: string, target: QaConfig['target']): void {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new TargetError(`"${baseUrl}" is not a valid URL.`);
  }
  if (target.allowProduction) return;

  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  const staging =
    target.stagingUrl !== undefined && new URL(target.stagingUrl).origin === url.origin;
  const vercel = url.hostname.endsWith('.vercel.app');
  if (local || staging || vercel) return;

  throw new TargetError(
    `Refusing to run tests against ${url.origin}: it is not localhost, target.stagingUrl or a *.vercel.app preview. ` +
      'Point --base-url at a staging or preview deployment, or set target.allowProduction: true if you really mean it.',
  );
}
