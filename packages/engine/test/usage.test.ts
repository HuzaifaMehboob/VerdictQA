import { describe, expect, it, vi } from 'vitest';
import type { AskClaudeRequest, ClaudeAnswer } from '../src/claude';
import { formatUsage } from '../src/format';
import { UsageLimitError, UsageMeter } from '../src/usage';

const answer = (text: string, costUsd = 0.01): ClaudeAnswer => ({
  text,
  model: 'm',
  durationMs: 100,
  costUsd,
  tokens: { input: 10, output: 20, cacheRead: 300, cacheCreation: 70 },
  turns: 2,
});

describe('UsageMeter', () => {
  it('adds up calls, tokens and cost in total and per step', async () => {
    const meter = new UsageMeter(10);
    const ask = meter.wrap(async (request: AskClaudeRequest) => answer(`ok ${request.step}`));

    expect(await ask({ model: 'm', prompt: 'p', step: 'parse' })).toBe('ok parse');
    await ask({ model: 'm', prompt: 'p', step: 'plan' });
    await ask({ model: 'm', prompt: 'p', step: 'plan' });
    await ask({ model: 'm', prompt: 'p' });

    const report = meter.report();
    expect(report.maxCalls).toBe(10);
    expect(report.total).toEqual({ calls: 4, tokens: 1600, costUsd: expect.closeTo(0.04) });
    expect(report.byStep.parse).toEqual({ calls: 1, tokens: 400, costUsd: 0.01 });
    expect(report.byStep.plan?.calls).toBe(2);
    expect(report.byStep.other?.calls).toBe(1);
    expect(formatUsage(report)).toBe(
      'Usage: 4 of 10 model calls (parse 1, plan 2, other 1) · 1.6k tokens · ~$0.04 list price',
    );
  });

  it('keeps a breakdown of every call, in order', async () => {
    const meter = new UsageMeter(10);
    const ask = meter.wrap(async () => answer('ok'));
    await ask({ model: 'm', prompt: 'p', step: 'review', label: 'review part 1' });
    await ask({ model: 'm', prompt: 'p' });

    expect(meter.report().calls).toEqual([
      {
        step: 'review',
        label: 'review part 1',
        model: 'm',
        durationMs: 100,
        input: 10,
        output: 20,
        cacheRead: 300,
        cacheCreation: 70,
        turns: 2,
        costUsd: 0.01,
      },
      expect.not.objectContaining({ label: expect.anything() }),
    ]);
  });

  it('stops before going past usage.maxPerRun calls, with a clear message', async () => {
    const call = vi.fn(async () => answer('ok'));
    const ask = new UsageMeter(2).wrap(call);
    await ask({ model: 'm', prompt: 'p' });
    await ask({ model: 'm', prompt: 'p' });

    const third = ask({ model: 'm', prompt: 'p', label: 'repair PD-2 AC4' });
    await expect(third).rejects.toBeInstanceOf(UsageLimitError);
    await expect(ask({ model: 'm', prompt: 'p', label: 'repair PD-2 AC4' })).rejects.toThrow(
      /Usage cap reached: 2 of 2 model calls .*usage\.maxPerRun.*repair PD-2 AC4/,
    );
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('does not count failed calls', async () => {
    const meter = new UsageMeter(5);
    const ask = meter.wrap(async () => {
      throw new Error('boom');
    });
    await expect(ask({ model: 'm', prompt: 'p' })).rejects.toThrow('boom');
    expect(meter.report().total.calls).toBe(0);
  });
});
