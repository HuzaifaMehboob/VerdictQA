import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { datasetSchema, DATASET_FILE, pickEntries, type Entry } from '../src/dataset';

const entry = {
  id: 'acme-12',
  repo: 'acme/widgets',
  pr: 12,
  title: 'Add tax',
  description: '',
  baseSha: 'a'.repeat(40),
  headSha: 'b'.repeat(40),
  bugs: [{ path: 'src/a.ts', start: 10, end: 12, note: 'tax twice', source: 'https://x/1' }],
};

describe('datasetSchema', () => {
  it('accepts a valid entry', () => {
    expect(datasetSchema.parse([entry])).toHaveLength(1);
  });

  it('rejects a bug with end < start and a repo without /', () => {
    const backwards = { ...entry, bugs: [{ ...entry.bugs[0]!, start: 12, end: 10 }] };
    expect(datasetSchema.safeParse([backwards]).success).toBe(false);
    expect(datasetSchema.safeParse([{ ...entry, repo: 'widgets' }]).success).toBe(false);
  });

  it('parses prs.json', () => {
    const entries = datasetSchema.parse(JSON.parse(readFileSync(DATASET_FILE, 'utf8')));
    expect(entries.length).toBeGreaterThan(0);
  });
});

describe('pickEntries', () => {
  const all: Entry[] = [
    { ...entry, id: 'p1', pilot: true },
    { ...entry, id: 's1', smoke: true },
    { ...entry, id: 'p2', pilot: true },
    { ...entry, id: 'x1' },
  ];
  const ids = (picked: Entry[]) => picked.map((item) => item.id);

  it('always runs the smoke set, then the scored entries (pilot only, first N)', () => {
    expect(ids(pickEntries(all, {}))).toEqual(['s1', 'p1', 'p2', 'x1']);
    expect(ids(pickEntries(all, { pilot: true }))).toEqual(['s1', 'p1', 'p2']);
    expect(ids(pickEntries(all, { limit: 1 }))).toEqual(['s1', 'p1']);
  });

  it('runs exactly the ids given with --only and rejects unknown ones', () => {
    expect(ids(pickEntries(all, { only: 'x1,p1' }))).toEqual(['p1', 'x1']);
    expect(() => pickEntries(all, { only: 'nope' })).toThrow(/Unknown entry id/);
  });
});
