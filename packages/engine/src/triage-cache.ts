import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Triage } from './results';

/**
 * Remembers triage verdicts per criterion in `<KEY>.triage.json` (next to the
 * spec, or in a cache folder that outlives the run, as in the worker), so a
 * failure seen before (same test, same criterion, same error) is not sent to
 * the model again on every re-run. Any change to the test, the criterion or
 * the error gives a new key, and the failure is triaged afresh.
 */

export interface FailureInput {
  testCode: string;
  criterion: string;
  error: string;
}

type Cache = Record<string, { key: string; triage: Triage }>;

/** `cacheDir` keeps the cache when the spec folder is new for every run (the worker). */
export function triageCachePath(specFile: string, cacheDir?: string): string {
  const name = path.basename(specFile).replace(/\.spec\.ts$/, '.triage.json');
  return path.join(cacheDir ?? path.dirname(specFile), name);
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
  cacheFile: string,
  criterionId: string,
  key: string,
): Promise<Triage | undefined> {
  const entry = (await readCache(cacheFile))[criterionId];
  return entry?.key === key ? entry.triage : undefined;
}

export async function saveTriage(
  cacheFile: string,
  criterionId: string,
  key: string,
  triage: Triage,
): Promise<void> {
  const cache = await readCache(cacheFile);
  cache[criterionId] = { key, triage };
  await mkdir(path.dirname(cacheFile), { recursive: true });
  await writeFile(cacheFile, `${JSON.stringify(cache, null, 2)}\n`, 'utf8');
}

async function readCache(cacheFile: string): Promise<Cache> {
  try {
    return JSON.parse(await readFile(cacheFile, 'utf8')) as Cache;
  } catch {
    return {};
  }
}
