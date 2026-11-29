import { eq } from 'drizzle-orm';
import type { Db } from './client';
import { upsertRepo } from './repos';
import { repos, repoSettings } from './schema';

/**
 * Dashboard settings per repo (QA-25). Stored as JSON; callers validate them
 * with repoSettingsSchema from @qa/shared before saving and after reading.
 */
export interface StoredRepoSettings {
  settings: unknown;
  updatedAt: string;
  updatedBy?: string;
}

export class RepoSettingsStore {
  constructor(private readonly db: Db) {}

  get(repoName: string): StoredRepoSettings | undefined {
    const row = this.db
      .select({
        settings: repoSettings.settings,
        updatedAt: repoSettings.updatedAt,
        updatedBy: repoSettings.updatedBy,
      })
      .from(repoSettings)
      .innerJoin(repos, eq(repoSettings.repoId, repos.id))
      .where(eq(repos.name, repoName))
      .get();
    if (!row) return undefined;
    return {
      settings: row.settings,
      updatedAt: row.updatedAt,
      ...(row.updatedBy && { updatedBy: row.updatedBy }),
    };
  }

  set(repoName: string, installationId: number, settings: unknown, updatedBy?: string): void {
    const repoId = upsertRepo(this.db, repoName, installationId);
    const updatedAt = new Date().toISOString();
    this.db
      .insert(repoSettings)
      .values({ repoId, settings, updatedAt, updatedBy: updatedBy ?? null })
      .onConflictDoUpdate({
        target: repoSettings.repoId,
        set: { settings, updatedAt, updatedBy: updatedBy ?? null },
      })
      .run();
  }

  /** Back to qa.config.yaml for this repo. */
  delete(repoName: string): void {
    const repo = this.db.select({ id: repos.id }).from(repos).where(eq(repos.name, repoName)).get();
    if (repo) this.db.delete(repoSettings).where(eq(repoSettings.repoId, repo.id)).run();
  }
}
