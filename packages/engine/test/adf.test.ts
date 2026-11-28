import { describe, expect, it } from 'vitest';
import { adfToText, type AdfNode } from '../src/adf';
import issue from './fixtures/issue-PD-1.json';

const doc = (...content: AdfNode[]): AdfNode => ({ type: 'doc', content });
const p = (text: string): AdfNode => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const li = (...content: AdfNode[]): AdfNode => ({ type: 'listItem', content });

describe('adfToText', () => {
  it('renders the saved sample description', () => {
    expect(adfToText(issue.fields.description as AdfNode)).toBe(
      [
        'As a visitor, I want to add an item to the list so I can keep track of it.',
        '',
        '### Acceptance criteria',
        '',
        '- Given I type a name and press Add, the item appears at the top of the list',
        '- Given the name is empty, the Add button is disabled',
        '- Given I added an item, the input is cleared and keeps focus',
        '  - so I can add another one right away',
        '- Given I reload the page, the items I added are still there',
        '',
        '### Notes',
        '',
        '- Design: https://example.com/designs/add-item',
      ].join('\n'),
    );
  });

  it('handles empty input', () => {
    expect(adfToText(null)).toBe('');
    expect(adfToText(undefined)).toBe('');
    expect(adfToText(doc())).toBe('');
  });

  it('passes plain strings through', () => {
    expect(adfToText('plain description')).toBe('plain description');
  });

  it('numbers ordered lists from their start attribute', () => {
    const list: AdfNode = {
      type: 'orderedList',
      attrs: { order: 3 },
      content: [li(p('a')), li(p('b'))],
    };
    expect(adfToText(doc(list))).toBe('3. a\n4. b');
  });

  it('renders task lists, code blocks, quotes, rules and tables', () => {
    const text = adfToText(
      doc(
        {
          type: 'taskList',
          content: [
            {
              type: 'taskItem',
              attrs: { state: 'DONE' },
              content: [{ type: 'text', text: 'done' }],
            },
            {
              type: 'taskItem',
              attrs: { state: 'TODO' },
              content: [{ type: 'text', text: 'todo' }],
            },
          ],
        },
        {
          type: 'codeBlock',
          attrs: { language: 'ts' },
          content: [{ type: 'text', text: 'x = 1' }],
        },
        { type: 'blockquote', content: [p('quoted')] },
        { type: 'rule' },
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                { type: 'tableHeader', content: [p('Name')] },
                { type: 'tableHeader', content: [p('Value')] },
              ],
            },
          ],
        },
      ),
    );
    expect(text).toBe(
      ['- [x] done\n- [ ] todo', '```ts\nx = 1\n```', '> quoted', '---', 'Name | Value'].join(
        '\n\n',
      ),
    );
  });

  it('keeps inline mentions, emoji, status and dates readable', () => {
    const text = adfToText(
      doc({
        type: 'paragraph',
        content: [
          { type: 'mention', attrs: { id: '1', text: '@Sam' } },
          { type: 'text', text: ' ' },
          { type: 'emoji', attrs: { shortName: ':tada:', text: '🎉' } },
          { type: 'text', text: ' ' },
          { type: 'status', attrs: { text: 'BLOCKED' } },
          { type: 'text', text: ' ' },
          { type: 'date', attrs: { timestamp: '1796083200000' } },
        ],
      }),
    );
    expect(text).toBe('@Sam 🎉 [BLOCKED] 2026-12-01');
  });

  it('falls back to the text inside unknown and container nodes', () => {
    const text = adfToText(
      doc(
        { type: 'panel', attrs: { panelType: 'info' }, content: [p('inside a panel')] },
        { type: 'somethingNew', content: [{ type: 'text', text: 'still shown' }] },
        { type: 'mediaSingle', content: [{ type: 'media', attrs: { id: 'x' } }] },
      ),
    );
    expect(text).toBe('inside a panel\n\nstill shown');
  });
});
