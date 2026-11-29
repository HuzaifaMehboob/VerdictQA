import { eq } from 'drizzle-orm';
import type { Db } from './client';
import { repos } from './schema';

/** Finds the repo by name, creating it (or updating its installation) as needed. Returns its id. */
export function upsertRepo(db: Db, name: string, installationId: number): number {
  const row = db
    .insert(repos)
    .values({ name, installationId })
    .onConflictDoUpdate({ target: repos.name, set: { installationId } })
    .returning({ id: repos.id })
    .get();
  return row.id;
}

export function findRepo(db: Db, name: string) {
  return db.select().from(repos).where(eq(repos.name, name)).get();
}
