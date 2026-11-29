import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  decryptSecret,
  EncryptionError,
  encryptionKeyFrom,
  encryptSecret,
  secretMasker,
} from '../src/index';

describe('encryptSecret / decryptSecret', () => {
  const key = randomBytes(32);

  it('round-trips, with a fresh IV every time', () => {
    const a = encryptSecret('jira-token-123', key);
    const b = encryptSecret('jira-token-123', key);
    expect(a).toMatch(/^v1:[^:]+:[^:]+:[^:]+$/);
    expect(a).not.toBe(b);
    expect(a).not.toContain('jira-token-123');
    expect(decryptSecret(a, key)).toBe('jira-token-123');
  });

  it('refuses a wrong key or a changed value', () => {
    const stored = encryptSecret('secret', key);
    expect(() => decryptSecret(stored, randomBytes(32))).toThrow(EncryptionError);
    const [v, iv, tag, data] = stored.split(':');
    const changed = [v, iv, tag, Buffer.from('other').toString('base64')].join(':');
    expect(() => decryptSecret(changed, key)).toThrow(/value was changed or ENCRYPTION_KEY/);
    expect(() => decryptSecret('plain text', key)).toThrow(/Not an encrypted value/);
    void data;
  });
});

describe('encryptionKeyFrom', () => {
  it('reads 64 hex characters or base64 of 32 bytes', () => {
    const raw = randomBytes(32);
    expect(encryptionKeyFrom({ ENCRYPTION_KEY: raw.toString('hex') })).toEqual(raw);
    expect(encryptionKeyFrom({ ENCRYPTION_KEY: raw.toString('base64') })).toEqual(raw);
  });

  it('explains a missing or wrong-sized key', () => {
    expect(() => encryptionKeyFrom({})).toThrow(/ENCRYPTION_KEY is not set/);
    expect(() => encryptionKeyFrom({ ENCRYPTION_KEY: 'abcd' })).toThrow(/must be 32 bytes/);
  });
});

describe('secretMasker', () => {
  it('masks known secret values, token-shaped strings and email addresses', () => {
    const mask = secretMasker({ JIRA_API_TOKEN: 'my-jira-token-value', VERCEL_TOKEN: 'short' });
    expect(
      mask(
        'token my-jira-token-value, gh token ghp_abcdefghijklmnopqrstuvwxyz123456, header Basic aGVsbG86d29ybGQxMjM=, user qa.person@example.com',
      ),
    ).toBe('token [secret], gh token [secret], header Basic [secret], user q***@example.com');
  });

  it('masks Atlassian tokens and private keys even when not in env', () => {
    const mask = secretMasker({});
    expect(mask(`ATATT${'x'.repeat(40)} done`)).toBe('[secret] done');
    expect(mask('-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----')).toBe(
      '[secret]',
    );
  });

  it('leaves ordinary log lines alone', () => {
    expect(secretMasker({})('run queued for PD-12 · HuzaifaMehboob/VerdictQA#5')).toBe(
      'run queued for PD-12 · HuzaifaMehboob/VerdictQA#5',
    );
  });
});
