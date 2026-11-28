import { describe, expect, it } from 'vitest';
import { extractAcceptanceCriteria } from '../src/criteria';

describe('extractAcceptanceCriteria', () => {
  it('takes the bullets under an "Acceptance criteria" heading and stops at the next heading', () => {
    const text = [
      'Intro text',
      '- not a criterion',
      '## Acceptance Criteria',
      '- first',
      '- second',
      '  - detail of second',
      '## Notes',
      '- not a criterion either',
    ].join('\n');
    expect(extractAcceptanceCriteria(text)).toEqual(['first', 'second — detail of second']);
  });

  it('recognises a label line such as "Acceptance criteria:" or "AC:"', () => {
    expect(
      extractAcceptanceCriteria('Acceptance criteria:\n1. one\n2) two\n\nNotes:\n- skip'),
    ).toEqual(['one', 'two']);
    expect(extractAcceptanceCriteria('AC:\n* alpha\n* beta')).toEqual(['alpha', 'beta']);
  });

  it('uses the lines of the section when it has no bullets', () => {
    const text = 'Acceptance criteria\nGiven A, then B\n\nGiven C, then D\n# Next';
    expect(extractAcceptanceCriteria(text)).toEqual(['Given A, then B', 'Given C, then D']);
  });

  it('strips task-list checkboxes', () => {
    expect(extractAcceptanceCriteria('### Acceptance criteria\n- [ ] open\n- [x] done')).toEqual([
      'open',
      'done',
    ]);
  });

  it('falls back to every bullet when there is no criteria section', () => {
    expect(extractAcceptanceCriteria('Some story\n- one\n- two')).toEqual(['one', 'two']);
  });

  it('falls back to Given/When/Then lines when there are no bullets', () => {
    const text = 'Story text\nGiven I am logged in, when I click Save, then it saves\nOther line';
    expect(extractAcceptanceCriteria(text)).toEqual([
      'Given I am logged in, when I click Save, then it saves',
    ]);
  });

  it('returns nothing when there is nothing to find', () => {
    expect(extractAcceptanceCriteria('')).toEqual([]);
    expect(extractAcceptanceCriteria('Just a sentence.')).toEqual([]);
  });

  it('copes with Windows line endings', () => {
    expect(extractAcceptanceCriteria('Acceptance criteria\r\n- a\r\n- b')).toEqual(['a', 'b']);
  });
});
