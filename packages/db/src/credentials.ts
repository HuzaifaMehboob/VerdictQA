import { asc, eq } from 'drizzle-orm';
import { decryptSecret, encryptSecret } from '@qa/shared';
import type { Db } from './client';
import { credentials } from './schema';

/**
 * Stored credentials (QA-20). Values are encrypted before they are written and
 * decrypted only by get(), when they are about to be used. Nothing here
 * returns an encrypted or plain value in a listing.
 */
export class CredentialStore {
  /** `key` is the 32-byte key from encryptionKeyFrom(ENCRYPTION_KEY). */
  constructor(
    private readonly db: Db,
    private readonly key: Buffer,
  ) {}

  set(name: string, value: string): void {
    const encryptedValue = encryptSecret(value, this.key);
    const updatedAt = new Date().toISOString();
    this.db
      .insert(credentials)
      .values({ name, encryptedValue, updatedAt })
      .onConflictDoUpdate({ target: credentials.name, set: { encryptedValue, updatedAt } })
      .run();
  }

  /** The plain value, decrypted now; undefined when it was never stored. */
  get(name: string): string | undefined {
    const row = this.db
      .select({ encryptedValue: credentials.encryptedValue })
      .from(credentials)
      .where(eq(credentials.name, name))
      .get();
    return row ? decryptSecret(row.encryptedValue, this.key) : undefined;
  }

  /** Names and when they changed; never the values. */
  list(): { name: string; updatedAt: string }[] {
    return this.db
      .select({ name: credentials.name, updatedAt: credentials.updatedAt })
      .from(credentials)
      .orderBy(asc(credentials.name))
      .all();
  }

  delete(name: string): void {
    this.db.delete(credentials).where(eq(credentials.name, name)).run();
  }
}
