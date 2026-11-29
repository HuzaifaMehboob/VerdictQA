import { defineConfig } from 'drizzle-kit';

// `npm run db:generate -w packages/db` writes a migration for schema changes.
export default defineConfig({
  dialect: 'sqlite',
  schema: './src/schema.ts',
  out: './drizzle',
});
