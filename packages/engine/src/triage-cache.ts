import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import type { Triage } from './results';

/**
 * Remembers triage verdicts per criterion in `tests/qa/<KEY>.triage.json`, so
 * a failure seen before (same test, same criterion, same error) is not sent
 * to the model again on every re-run. Any change to the test, the criterion
 * or the error gives a new key, and the failure is triaged afresh.
 */

export interface FailureInput {
  testCode: string;
  criterion: string;
  error: string;
}

type Cache = Record<string, { key: string; triage: Triage }>;

export function triageCachePath(specFile: string): string {
  return specFile.replace(/\.spec\.ts$/, '.triage.json');
}

/** Digits are blanked so timings, counts and ports in the error don't count as a new failure. */
export function failureKey({ testCode, criterion, error }: FailureInput): string {
  const normalized = error.replace(/\d+/g, '0').replace(/\s+/g, ' ').trim();
  return createHash('sha256')
    .update(JSON.stringify([testCode, criterion, normalized]))
    .digest('hex')
    .slice(0, 16);
}

export async function cachedTriage(
  specFile: string,
  criterionId: string,
  key: string,
): Promise<Triage | undefined> {
  const entry = (await readCache(specFile))[criterionId];
  return entry?.key === key ? entry.triage : undefined;
}

export async function saveTriage(
  specFile: string,
  criterionId: string,
  key: string,
  triage: Triage,
): Promise<void> {
  const cache = await readCache(specFile);
  cache[criterionId] = { key, triage };
  await writeFile(triageCachePath(specFile), `${JSON.stringify(cache, null, 2)}\n`, 'utf8');
}

async function readCache(specFile: string): Promise<Cache> {
  try {
    return JSON.parse(await readFile(triageCachePath(specFile), 'utf8')) as Cache;
  } catch {
    return {};
  }
}
