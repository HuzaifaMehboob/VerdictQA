import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Encrypts stored credentials with AES-256-GCM (QA-20). The key comes from
 * one ENCRYPTION_KEY environment variable: 32 random bytes, written as 64
 * hex characters or base64. Ciphertexts look like `v1:<iv>:<tag>:<data>`
 * (base64 parts), so a wrong key or a changed value fails to decrypt instead
 * of returning garbage.
 */

export class EncryptionError extends Error {
  override name = 'EncryptionError';
}

const VERSION = 'v1';

/** Reads ENCRYPTION_KEY into a 32-byte key. Throws with a hint when it is missing or the wrong size. */
export function encryptionKeyFrom(env: NodeJS.ProcessEnv): Buffer {
  const raw = env.ENCRYPTION_KEY?.trim();
  if (!raw) {
    throw new EncryptionError(
      "ENCRYPTION_KEY is not set. Create one with: node -e \"console.log(require('crypto').randomBytes(32).toString('hex'))\"",
    );
  }
  const key = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
  if (key.length !== 32) {
    throw new EncryptionError('ENCRYPTION_KEY must be 32 bytes: 64 hex characters or base64.');
  }
  return key;
}

export function encryptSecret(plaintext: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const parts = [iv, cipher.getAuthTag(), data].map((part) => part.toString('base64'));
  return [VERSION, ...parts].join(':');
}

export function decryptSecret(ciphertext: string, key: Buffer): string {
  const [version, iv, tag, data] = ciphertext.split(':');
  if (version !== VERSION || !iv || !tag || data === undefined) {
    throw new EncryptionError('Not an encrypted value (expected v1:<iv>:<tag>:<data>).');
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString(
      'utf8',
    );
  } catch {
    throw new EncryptionError(
      'Could not decrypt: the value was changed or ENCRYPTION_KEY is not the key it was saved with.',
    );
  }
}
