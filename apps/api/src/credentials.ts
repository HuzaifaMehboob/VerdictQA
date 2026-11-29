// Manages encrypted stored credentials (QA-20):
//   npm run credentials -w apps/api -- set JIRA_API_TOKEN   (value read from the env / .env)
//   npm run credentials -w apps/api -- list
//   npm run credentials -w apps/api -- delete JIRA_API_TOKEN
// The value is never taken from the command line, so it stays out of shell history.
import path from 'node:path';
import { CredentialStore, openDb } from '@qa/db';
import { loadDotEnv } from '@qa/engine';
import { encryptionKeyFrom } from '@qa/shared';
import { repoRoot } from './root';

loadDotEnv(process.cwd());
const root = repoRoot();
const [command, name] = process.argv.slice(2);

try {
  const db = openDb(path.resolve(root, process.env.QA_DB_PATH ?? path.join('data', 'qa.db')));
  const store = new CredentialStore(db, encryptionKeyFrom(process.env));
  if (command === 'set' && name) {
    const value = process.env[name]?.trim();
    if (!value)
      throw new Error(
        `${name} is not set in the environment or .env, so there is nothing to store.`,
      );
    store.set(name, value);
    console.log(`Stored ${name} encrypted. You can now remove it from .env.`);
  } else if (command === 'delete' && name) {
    store.delete(name);
    console.log(`Deleted ${name}.`);
  } else if (command === 'list') {
    const rows = store.list();
    console.log(
      rows.length
        ? rows.map((r) => `${r.name}  (updated ${r.updatedAt})`).join('\n')
        : 'No stored credentials.',
    );
  } else {
    console.log('Usage: credentials set <NAME> | delete <NAME> | list');
    process.exitCode = 2;
  }
  db.$client.close();
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
