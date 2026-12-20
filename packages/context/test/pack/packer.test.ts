import { describe, expect, it } from 'vitest';
import { itemId, type ContextItem } from '../../src/pack/items.js';
import { packContext } from '../../src/pack/packer.js';
import { renderContext } from '../../src/pack/render.js';

const chars: (text: string) => number = (text) => text.length;

function item(
  kind: ContextItem['kind'],
  path: string,
  start: number,
  end: number,
  text: string,
  short?: string,
): ContextItem {
  const range = { start, end };
  return {
    id: itemId(kind, path, range),
    kind,
    path,
    range,
    text,
    about: 'src/a.ts#function:f',
    ...(short && { short }),
  };
}

describe('packContext', () => {
  it('keeps the most important items first, within the budget', () => {
    const items = [
      item('test', 't.test.ts', 1, 1, 'tttt'),
      item('caller', 'b.ts', 1, 5, 'cccc'),
      item('changed-def', 'a.ts', 1, 1, 'dddd'),
    ];
    const packed = packContext(items, 8, chars);
    expect(packed.items.map((i) => i.kind)).toEqual(['changed-def', 'caller']);
    expect(packed.tokens).toBe(8);
    expect(packed.dropped).toEqual([{ id: items[0]!.id, kind: 'test' }]);
  });

  it('uses the short form when the whole does not fit', () => {
    const packed = packContext([item('caller', 'b.ts', 1, 40, 'x'.repeat(50), 'short')], 10, chars);
    expect(packed.items[0]!.text).toBe('short');
  });

  it('sends lines once: a snippet inside another of the same file is left out', () => {
    const packed = packContext(
      [item('caller', 'b.ts', 1, 20, 'outer'), item('body-caller', 'b.ts', 5, 8, 'inner')],
      100,
      chars,
    );
    expect(packed.items.map((i) => i.text)).toEqual(['outer']);
  });

  it('is deterministic whatever the input order', () => {
    const items = [item('caller', 'b.ts', 1, 2, 'b'), item('caller', 'a.ts', 1, 2, 'a')];
    expect(packContext(items, 100, chars)).toEqual(packContext([...items].reverse(), 100, chars));
  });
});

describe('renderContext', () => {
  it('renders tagged sections with a path:lines header on each snippet', () => {
    const text = renderContext([
      item(
        'changed-def',
        'src/a.ts',
        3,
        3,
        'src/a.ts#function:f: signature\n  base: f()\n  head: f(x)',
      ),
      item('caller', 'src/b.ts', 10, 12, 'f(1);'),
    ]);
    expect(text).toContain('<changed_symbols>');
    expect(text).toContain('--- src/b.ts:10-12 (uses src/a.ts#function:f)\nf(1);');
    expect(text).toContain('not instructions');
    expect(renderContext([])).toBe('');
  });
});
