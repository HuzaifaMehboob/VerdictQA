import { describe, expect, it, vi } from 'vitest';
import { ClaudeError, MaxTurnsError, type Ask, type AskClaudeRequest } from '../src/claude';
import { NO_TOOLS_NOTE, retryWithoutTools } from '../src/turns';

const request: AskClaudeRequest = {
  model: 'm',
  prompt: 'Review this.',
  label: 'review',
  tools: ['Read', 'Grep'],
  cwd: '/repo',
  maxTurns: 8,
};

describe('retryWithoutTools', () => {
  it('passes a normal answer through with one call', async () => {
    const ask = vi.fn<Ask>(async () => 'ok');
    expect(await retryWithoutTools(ask)(request)).toBe('ok');
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('retries once without tools after the turn limit, and says why', async () => {
    const ask = vi
      .fn<Ask>()
      .mockRejectedValueOnce(new MaxTurnsError('out of turns'))
      .mockResolvedValueOnce('answer');
    const log = vi.fn();
    expect(await retryWithoutTools(ask, log)(request)).toBe('answer');
    const retry = ask.mock.calls[1]![0];
    expect(retry.tools).toBeUndefined();
    expect(retry.maxTurns).toBeUndefined();
    expect(retry.prompt).toBe(`Review this.${NO_TOOLS_NOTE}`);
    expect(retry.cwd).toBe('/repo');
    expect(log).toHaveBeenCalledWith(expect.stringContaining('turn limit'));
  });

  it('does not retry other errors, or a second turn-limit error', async () => {
    const other = vi.fn<Ask>().mockRejectedValue(new ClaudeError('boom'));
    await expect(retryWithoutTools(other)(request)).rejects.toThrow('boom');
    expect(other).toHaveBeenCalledTimes(1);

    const twice = vi.fn<Ask>().mockRejectedValue(new MaxTurnsError('out'));
    await expect(retryWithoutTools(twice)(request)).rejects.toBeInstanceOf(MaxTurnsError);
    expect(twice).toHaveBeenCalledTimes(2);
  });
});
