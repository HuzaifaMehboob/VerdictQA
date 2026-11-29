import { parseConfig } from '@qa/shared';

/** The qa.config.yaml the API tests use. */
export const testConfig = parseConfig({
  models: { parse: 'haiku', plan: 'opus', repair: 'sonnet', summarize: 'haiku' },
  usage: { maxPerRun: 50 },
  target: { productionUrls: ['https://verdictqa.vercel.app'] },
  jira: { baseUrl: 'https://example.atlassian.net', email: 'qa@example.com' },
});
