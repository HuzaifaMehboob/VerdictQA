import { loadDotEnv } from '@qa/engine';
import { createApp } from './app';
import { parseApiEnv } from './env';
import { repoRoot } from './root';

loadDotEnv(process.cwd());

let env;
try {
  env = parseApiEnv(process.env, repoRoot());
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}

const app = await createApp(env);
await app.listen(env.port, '127.0.0.1');
console.log(`API listening on http://localhost:${env.port} (webhooks: POST /webhooks/github)`);
console.log(`Jobs go to ${env.dbPath}; start the worker with: npm run worker -w apps/api`);
