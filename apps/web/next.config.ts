import type { NextConfig } from 'next';

/**
 * The dashboard and the API share one origin: /api/* is proxied to the NestJS
 * API, so the session cookie and the GitHub OAuth callback
 * (<WEB_URL>/api/auth/github/callback) stay on the dashboard's address.
 */
const apiUrl = process.env.API_URL ?? 'http://localhost:3000';

const config: NextConfig = {
  // @qa/shared ships TypeScript source (the settings form uses its Zod schema).
  transpilePackages: ['@qa/shared'],
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${apiUrl}/:path*` }];
  },
};

export default config;
