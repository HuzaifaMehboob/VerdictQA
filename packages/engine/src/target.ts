import type { QaConfig } from '@qa/shared';

export class TargetError extends Error {
  override name = 'TargetError';
}

/**
 * True when `url` is one of `productionUrls`: same origin, and inside its path
 * when the production URL has one (https://shop.example.com/app covers /app/...).
 */
export function isProductionUrl(url: string, productionUrls: readonly string[]): boolean {
  const target = new URL(url);
  return productionUrls.some((entry) => {
    const production = new URL(entry);
    if (production.origin !== target.origin) return false;
    const base = production.pathname.replace(/\/+$/, '');
    return !base || target.pathname === base || target.pathname.startsWith(`${base}/`);
  });
}

/**
 * Generated tests create and delete data, so they only run against a safe
 * target (QA-19). A URL listed in `target.productionUrls` is always refused,
 * even on Vercel; use smoke mode (`qa run --smoke`) for production. Otherwise
 * localhost, the configured staging URL and *.vercel.app previews are allowed.
 * `target.allowProduction: true` turns all of this off.
 */
export function assertSafeTarget(baseUrl: string, target: QaConfig['target']): void {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new TargetError(`"${baseUrl}" is not a valid URL.`);
  }
  if (target.allowProduction) return;

  if (isProductionUrl(url.href, target.productionUrls)) {
    throw new TargetError(
      `Refusing to run tests against ${url.origin}: it is a production URL (target.productionUrls). ` +
        'Generated tests create and delete data. Use smoke mode (qa run --smoke), which only opens pages, ' +
        'or set target.allowProduction: true if you really mean it.',
    );
  }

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
