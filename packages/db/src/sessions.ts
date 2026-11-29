import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, lte } from 'drizzle-orm';
import { decryptSecret, encryptSecret } from '@qa/shared';
import type { Db } from './client';
import { sessions } from './schema';

/**
 * Dashboard sessions (QA-21). create() returns a random token for the
 * httpOnly cookie; only its SHA-256 hash is stored. The user's GitHub token
 * is encrypted with the same key as other credentials.
 */

export interface SessionUser {
  githubUserId: number;
  login: string;
  avatarUrl?: string;
}

export interface Session extends SessionUser {
  id: number;
  /** Decrypted only when the session is read for a request. */
  githubToken: string;
  expiresAt: string;
}

const SESSION_DAYS = 7;
const hash = (token: string) => createHash('sha256').update(token).digest('hex');

export class SessionStore {
  constructor(
    private readonly db: Db,
    private readonly key: Buffer,
  ) {}

  /** Starts a session and returns the token to put in the cookie. */
  create(user: SessionUser, githubToken: string, now = new Date()): string {
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(now.getTime() + SESSION_DAYS * 86_400_000).toISOString();
    this.db
      .insert(sessions)
      .values({
        tokenHash: hash(token),
        githubUserId: user.githubUserId,
        login: user.login,
        avatarUrl: user.avatarUrl ?? null,
        encryptedGithubToken: encryptSecret(githubToken, this.key),
        expiresAt,
      })
      .run();
    return token;
  }

  /** The session for a cookie token, or undefined when it is unknown or expired. */
  get(token: string | undefined, now = new Date()): Session | undefined {
    if (!token) return undefined;
    const row = this.db
      .select()
      .from(sessions)
      .where(and(eq(sessions.tokenHash, hash(token)), gt(sessions.expiresAt, now.toISOString())))
      .get();
    if (!row) return undefined;
    return {
      id: row.id,
      githubUserId: row.githubUserId,
      login: row.login,
      ...(row.avatarUrl && { avatarUrl: row.avatarUrl }),
      githubToken: decryptSecret(row.encryptedGithubToken, this.key),
      expiresAt: row.expiresAt,
    };
  }

  delete(token: string): void {
    this.db
      .delete(sessions)
      .where(eq(sessions.tokenHash, hash(token)))
      .run();
  }

  /** Removes expired sessions. */
  prune(now = new Date()): void {
    this.db.delete(sessions).where(lte(sessions.expiresAt, now.toISOString())).run();
  }
}

export const SESSION_MAX_AGE_SECONDS = SESSION_DAYS * 86_400;
