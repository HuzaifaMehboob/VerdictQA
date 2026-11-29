/**
 * Masks secrets in text before it is logged (QA-20): the exact values of
 * known secret variables, anything that looks like a token or key, and email
 * addresses.
 */

/** Environment variables whose values must never appear in logs. */
export const SECRET_ENV_NAMES = [
  'JIRA_API_TOKEN',
  'GITHUB_WEBHOOK_SECRET',
  'VERCEL_TOKEN',
  'VERCEL_AUTOMATION_BYPASS_SECRET',
  'ENCRYPTION_KEY',
  'ANTHROPIC_API_KEY',
];

const TOKEN_PATTERNS = [
  /\bATATT[A-Za-z0-9_\-=]{20,}/g, // Atlassian API tokens
  /\bgh[opsur]_[A-Za-z0-9]{20,}/g, // GitHub tokens
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bsk-ant-[A-Za-z0-9_-]{20,}/g, // Anthropic keys
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/gi,
];

const EMAIL = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

/** Builds a masking function for the secrets in `env` (values shorter than 8 characters are ignored). */
export function secretMasker(env: NodeJS.ProcessEnv = process.env): (text: string) => string {
  const values = SECRET_ENV_NAMES.map((name) => env[name]?.trim())
    .filter((value): value is string => !!value && value.length >= 8)
    .sort((a, b) => b.length - a.length);

  return (text) => {
    let masked = text;
    for (const value of values) masked = masked.split(value).join('[secret]');
    for (const pattern of TOKEN_PATTERNS) {
      masked = masked.replace(pattern, (_match, scheme?: string) =>
        typeof scheme === 'string' && /^(bearer|basic)$/i.test(scheme)
          ? `${scheme} [secret]`
          : '[secret]',
      );
    }
    return masked.replace(EMAIL, (email) => `${email[0]}***@${email.split('@')[1]}`);
  };
}
