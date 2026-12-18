import { describe, expect, it } from 'vitest';
import { breaksCallers, changedSymbols } from '../../src/pack/changed-symbols.js';
import type { ChangedFile, FileOutline } from '../../src/pack/types.js';
import { symbol } from './helpers.js';

const file = (touched: { start: number; end: number }[]): ChangedFile => ({
  path: 'src/a.ts',
  status: 'modified',
  touched,
  size: 100,
});
const outline = (...symbols: ReturnType<typeof symbol>[]): FileOutline => ({
  path: 'src/a.ts',
  symbols,
  imports: [],
});

describe('changedSymbols', () => {
  it('finds added, removed, signature, export and body changes', () => {
    const base = outline(
      symbol({ name: 'kept', start: 1, end: 3 }),
      symbol({
        name: 'resigned',
        start: 5,
        end: 7,
        signature: 'export function resigned(a: string)',
      }),
      symbol({ name: 'hidden', start: 9, end: 10 }),
      symbol({ name: 'gone', start: 12, end: 14 }),
      symbol({ name: 'edited', start: 16, end: 20 }),
    );
    const head = outline(
      symbol({ name: 'kept', start: 1, end: 3 }),
      symbol({
        name: 'resigned',
        start: 5,
        end: 7,
        signature: 'export function resigned(a: string, b: number)',
      }),
      symbol({ name: 'hidden', start: 9, end: 10, exported: false }),
      symbol({ name: 'edited', start: 12, end: 16 }),
      symbol({ name: 'fresh', start: 18, end: 19 }),
    );
    const changes = changedSymbols(file([{ start: 14, end: 14 }]), base, head).map((s) => [
      s.name,
      s.changes,
    ]);
    expect(changes).toEqual([
      ['resigned', ['signature']],
      ['hidden', ['export']],
      ['edited', ['body']],
      ['fresh', ['added']],
      ['gone', ['removed']],
    ]);
  });

  it('ignores whitespace-only signature changes and untouched bodies', () => {
    const base = outline(symbol({ name: 'f', start: 1, end: 5, signature: 'function f(a,  b)' }));
    const head = outline(symbol({ name: 'f', start: 1, end: 5, signature: 'function f(a, b)' }));
    expect(changedSymbols(file([{ start: 9, end: 9 }]), base, head)).toEqual([]);
  });

  it('treats every symbol of an added file as added, of a deleted file as removed', () => {
    const one = outline(symbol({ name: 'f', start: 1, end: 2 }));
    expect(changedSymbols(file([]), null, one)[0]!.changes).toEqual(['added']);
    expect(changedSymbols(file([]), one, null)[0]!.changes).toEqual(['removed']);
  });

  it('says which changes can break callers', () => {
    const [removed] = changedSymbols(
      file([]),
      outline(symbol({ name: 'f', start: 1, end: 2 })),
      null,
    );
    expect(breaksCallers(removed!)).toBe(true);
    const base = outline(symbol({ name: 'g', start: 1, end: 3 }));
    const [body] = changedSymbols(file([{ start: 2, end: 2 }]), base, base);
    expect(breaksCallers(body!)).toBe(false);
  });
});
