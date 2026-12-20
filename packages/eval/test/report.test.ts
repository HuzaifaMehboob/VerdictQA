import { describe, expect, it } from 'vitest';
import type { Entry } from '../src/dataset';
import { labelsCsv, readLabels } from '../src/report';
import type { EntryResult } from '../src/run';

const entry = (id: string, smoke = false): Entry => ({
  id,
  repo: 'acme/widgets',
  pr: 1,
  title: 't',
  description: '',
  baseSha: 'a'.repeat(40),
  headSha: 'b'.repeat(40),
  ...(smoke && { smoke }),
  bugs: [],
});

const result = (id: string, count: number): EntryResult => ({
  id,
  status: 'ok',
  findings: Array.from({ length: count }, (_, line) => ({
    path: 'src/a.ts',
    line,
    severity: 'P1',
    title: `Bug, "quoted" ${line}`,
    verified: line % 2 === 0,
  })),
  calls: [],
  ms: 1,
});

describe('labelsCsv', () => {
  it('picks the same 30 verified, scored findings on every run and reads labels back', () => {
    const entries = [entry('e1'), entry('e2'), entry('s1', true)];
    const results = [result('e1', 40), result('e2', 40), result('s1', 40)];
    const csv = labelsCsv(results, entries);
    expect(labelsCsv(results, entries)).toBe(csv);
    const rows = csv.trim().split('\n');
    expect(rows[0]).toBe('finding id,path,line,title,valid');
    expect(rows).toHaveLength(31);
    expect(csv).not.toContain('s1#');

    const filled = csv
      .trim()
      .split('\n')
      .map((row, index) => (index === 1 ? `${row}yes` : index === 2 ? `${row}no` : row))
      .join('\n');
    const labels = readLabels(filled);
    expect([...labels.values()]).toEqual([true, false]);
    expect([...labels.keys()][0]).toMatch(/^e[12]#\d+$/);
  });
});
