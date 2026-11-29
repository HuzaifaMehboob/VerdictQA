// Applies pending migrations: npm run db:migrate -w packages/db
// Uses QA_DB_PATH, or data/qa.db at the repo root (the same default as the API and worker).
// Opening the database through openDb() also migrates, so this is for doing it on purpose.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from './client';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const file = path.resolve(repoRoot, process.env.QA_DB_PATH ?? path.join('data', 'qa.db'));

openDb(file).$client.close();
console.log(`Database is up to date: ${file}`);
