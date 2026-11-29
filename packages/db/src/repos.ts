import { eq, inArray } from 'drizzle-orm';
import type { Db } from './client';
import { repos } from './schema';

/**
 * Finds the repo by name, creating it (or updating its installation) as needed.
 * New repos are switched off until someone turns them on in the dashboard.
 * Returns its id.
 */
export function upsertRepo(db: Db, name: string, installationId: number): number {
  const row = db
    .insert(repos)
    .values({ name, installationId, enabled: false })
    .onConflictDoUpdate({ target: repos.name, set: { installationId } })
    .returning({ id: repos.id })
    .get();
  return row.id;
}

export function findRepo(db: Db, name: string) {
  return db.select().from(repos).where(eq(repos.name, name)).get();
}

/** The repos with these names that are in the database, keyed by name. */
export function findRepos(db: Db, names: string[]) {
  if (names.length === 0) return new Map<string, typeof repos.$inferSelect>();
  const rows = db.select().from(repos).where(inArray(repos.name, names)).all();
  return new Map(rows.map((row) => [row.name, row]));
}

/** Switches the agent on or off for a repo (creating its row if needed). */
export function setRepoEnabled(
  db: Db,
  name: string,
  installationId: number,
  enabled: boolean,
): void {
  db.insert(repos)
    .values({ name, installationId, enabled })
    .onConflictDoUpdate({ target: repos.name, set: { installationId, enabled } })
    .run();
}
