import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { z } from 'zod';
import type { Ticket } from './jira';
import { criterionSchema } from './parse';

/**
 * `tests/qa/<KEY>.meta.json` sits next to each generated spec and records what
 * it was generated from. When a ticket's criteria hash still matches, the
 * saved spec is reused and no AI call is made.
 */
export const specMetaSchema = z.object({
  ticket: z.string(),
  title: z.string(),
  /** SHA-256 of the ticket's criteria, see {@link ticketHash}. */
  hash: z.string(),
  /** The criteria as parsed by the parse model when the spec was written. */
  criteria: z.array(criterionSchema),
  models: z.object({ parse: z.string(), plan: z.string() }),
  generatedAt: z.string(),
});

export type SpecMeta = z.infer<typeof specMetaSchema>;

/**
 * Hashes what the tests are generated from. It uses the criteria found
 * locally (no AI), or the whole description when none are found, with
 * whitespace normalised so reformatting a ticket does not count as a change.
 */
export function ticketHash(ticket: Pick<Ticket, 'acceptanceCriteria' | 'description'>): string {
  const source =
    ticket.acceptanceCriteria.length > 0 ? ticket.acceptanceCriteria : [ticket.description];
  const normalized = source.map((text) => text.replace(/\s+/g, ' ').trim());
  return createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

export function metaPathFor(specFile: string): string {
  return specFile.replace(/\.spec\.ts$/, '.meta.json');
}

/** Reads the meta file of a spec. Missing or unreadable meta counts as "no meta". */
export async function readSpecMeta(specFile: string): Promise<SpecMeta | undefined> {
  try {
    return specMetaSchema.parse(JSON.parse(await readFile(metaPathFor(specFile), 'utf8')));
  } catch {
    return undefined;
  }
}

export async function writeSpecMeta(specFile: string, meta: SpecMeta): Promise<void> {
  await writeFile(metaPathFor(specFile), `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
}

/** True when the spec exists and was generated from the ticket's current criteria. */
export async function isSpecFresh(specFile: string, ticket: Ticket): Promise<boolean> {
  if (!existsSync(specFile)) return false;
  const meta = await readSpecMeta(specFile);
  return meta?.hash === ticketHash(ticket);
}
