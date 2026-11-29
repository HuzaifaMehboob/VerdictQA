import { describe, expect, it, vi } from 'vitest';
import type { Ask } from '../src/claude';
import { parseCriteria, ParseError, parsePrompt, validateCriteria } from '../src/parse';

const ticket = {
  key: 'PD-1',
  title: 'Add item',
  description:
    '### Acceptance criteria\n\n- Given I add "Milk", it appears at the top\n- It should be fast',
};

const goodAnswer = JSON.stringify([
  {
    id: 'AC1',
    text: 'Given I add "Milk", it appears at the top',
    vague: false,
    reason: 'Item shown first.',
  },
  { id: 'AC2', text: 'It should be fast', vague: true, reason: 'No measurable result.' },
]);

describe('parsePrompt', () => {
  it('includes the ticket and asks for JSON only', () => {
    const prompt = parsePrompt(ticket);
    expect(prompt).toContain('Ticket: PD-1');
    expect(prompt).toContain('Title: Add item');
    expect(prompt).toContain('It should be fast');
    expect(prompt).toMatch(/ONLY a JSON array/);
  });
});

describe('validateCriteria', () => {
  it('accepts fenced JSON and renumbers ids in order', () => {
    const answer =
      '```json\n' + goodAnswer.replace('"AC1"', '"x"').replace('"AC2"', '"y"') + '\n```';
    expect(validateCriteria(answer).map((c) => c.id)).toEqual(['AC1', 'AC2']);
  });

  it('rejects answers without an array, bad JSON, and schema mismatches', () => {
    expect(() => validateCriteria('no json here')).toThrow(ParseError);
    expect(() => validateCriteria('[{"id": "AC1",]')).toThrow(/does not parse/);
    expect(() => validateCriteria('[{"id":"AC1","text":"x","vague":"no","reason":""}]')).toThrow(
      /0\.vague/,
    );
  });
});

describe('parseCriteria', () => {
  it('returns the criteria from a valid answer with one call', async () => {
    const ask = vi.fn<Ask>(async () => goodAnswer);
    const criteria = await parseCriteria(ticket, { ask, model: 'claude-haiku-5-5' });
    expect(criteria).toHaveLength(2);
    expect(criteria[1]).toMatchObject({ vague: true });
    expect(ask).toHaveBeenCalledOnce();
    expect(ask.mock.calls[0]![0]).toMatchObject({ model: 'claude-haiku-5-5', label: 'parse PD-1' });
  });

  it('retries once, sending the error message and the previous answer', async () => {
    const ask = vi
      .fn<Ask>()
      .mockResolvedValueOnce('Sure! Here are the criteria.')
      .mockResolvedValueOnce(goodAnswer);
    const criteria = await parseCriteria(ticket, { ask, model: 'm' });
    expect(criteria).toHaveLength(2);
    const retry = ask.mock.calls[1]![0];
    expect(retry.label).toBe('parse PD-1 (retry)');
    expect(retry.prompt).toContain('not usable: the answer contains no JSON array');
    expect(retry.prompt).toContain('Sure! Here are the criteria.');
  });

  it('gives up after one retry', async () => {
    const ask = vi.fn<Ask>(async () => 'still not json');
    await expect(parseCriteria(ticket, { ask, model: 'm' })).rejects.toThrow(
      /Could not parse the criteria of PD-1 after one retry/,
    );
    expect(ask).toHaveBeenCalledTimes(2);
  });
});
