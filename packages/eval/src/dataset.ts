import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

/** The PRs the review is measured on: each with fixed SHAs and the bugs a later fix showed. */
export const DATASET_FILE = fileURLToPath(new URL('../dataset/prs.json', import.meta.url));

const sha = z.string().regex(/^[0-9a-f]{40}$/, 'must be a full 40-character commit SHA');

/** A bug: lines of the PR's head that the follow-up fix changed. */
const bugSchema = z
  .object({
    path: z.string().min(1),
    start: z.number().int().positive(),
    end: z.number().int().positive(),
    note: z.string(),
    /** Where the bug is known from, e.g. the fix commit's URL. */
    source: z.string().min(1),
  })
  .strict()
  .refine((bug) => bug.end >= bug.start, { message: 'end must not be before start' });

export const entrySchema = z
  .object({
    id: z.string().min(1),
    repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/, 'must be owner/name'),
    pr: z.number().int().positive(),
    title: z.string(),
    description: z.string(),
    baseSha: sha,
    headSha: sha,
    /** One of the first entries, run on their own to check the harness and the scoring. */
    pilot: z.boolean().optional(),
    /** Kept unseen while prompts and models are tuned: only final results are read from these. */
    holdout: z.boolean().optional(),
    /** This repo's own test PRs: always run and reported, never scored. */
    smoke: z.boolean().optional(),
    bugs: z.array(bugSchema),
  })
  .strict();

export const datasetSchema = z
  .array(entrySchema)
  .refine((entries) => new Set(entries.map((entry) => entry.id)).size === entries.length, {
    message: 'ids must be unique',
  });

export type Entry = z.infer<typeof entrySchema>;
export type Bug = Entry['bugs'][number];

export async function loadDataset(file = DATASET_FILE): Promise<Entry[]> {
  return datasetSchema.parse(JSON.parse(await readFile(file, 'utf8')));
}

/**
 * Smoke entries are always run; scored entries can be narrowed to the pilot and
 * cut to the first N. `--only` runs exactly the ids given (one batch), `--repo` a repo's
 * scored entries (`calcom`), `--split` the tuning or the unseen part.
 */
export function pickEntries(
  all: Entry[],
  opts: { only?: string; repo?: string; split?: string; pilot?: boolean; limit?: number },
): Entry[] {
  if (opts.only) {
    const ids = opts.only.split(',').map((id) => id.trim());
    const unknown = ids.filter((id) => !all.some((entry) => entry.id === id));
    if (unknown.length) throw new Error(`Unknown entry id(s): ${unknown.join(', ')}`);
    return all.filter((entry) => ids.includes(entry.id));
  }
  if (opts.split !== undefined && !['tune', 'holdout'].includes(opts.split)) {
    throw new Error('--split must be tune or holdout');
  }
  const scored = all.filter(
    (entry) =>
      !entry.smoke &&
      (!opts.pilot || entry.pilot) &&
      (!opts.repo || entry.id.split('-').includes(opts.repo)) &&
      (!opts.split || Boolean(entry.holdout) === (opts.split === 'holdout')),
  );
  if (opts.repo) {
    if (scored.length === 0) throw new Error(`No scored entries for --repo ${opts.repo}`);
    return scored.slice(0, opts.limit ?? scored.length);
  }
  return [...all.filter((entry) => entry.smoke), ...scored.slice(0, opts.limit ?? scored.length)];
}
