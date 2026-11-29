// Forwards GitHub webhooks from a smee.io channel to the local API:
//   npm run smee -w apps/api
// Without SMEE_URL in .env, it creates a channel and prints its URL to use as
// the GitHub App's webhook URL.
import { loadDotEnv } from '@qa/engine';
import SmeeClient from 'smee-client';

loadDotEnv(process.cwd());

const port = Number(process.env.PORT ?? 3000);
// SMEE_TARGET: where the API is, e.g. http://api:3000/webhooks/github in docker compose.
const target = process.env.SMEE_TARGET?.trim() || `http://localhost:${port}/webhooks/github`;
let source = process.env.SMEE_URL?.trim();

if (!source) {
  source = await SmeeClient.createChannel();
  console.log(
    `No SMEE_URL set, so a new channel was created:\n\n  ${source}\n\n` +
      'Put it in .env as SMEE_URL=... and set it as the Webhook URL of your GitHub App.\n',
  );
}

console.log(`Forwarding ${source} → ${target}`);
await new SmeeClient({ source, target, logger: console }).start();
