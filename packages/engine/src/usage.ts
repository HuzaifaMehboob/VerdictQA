import type { Ask, AskClaudeRequest, ClaudeAnswer, UsageStep } from './claude';

export class UsageLimitError extends Error {
  override name = 'UsageLimitError';
}

export interface UsageTotals {
  calls: number;
  /** Input + output + cache tokens, as Claude Code reports them. */
  tokens: number;
  /** List price reported by Claude Code. */
  costUsd: number;
}

export interface UsageReport {
  /** `usage.maxPerRun`: the most model calls one run may make. */
  maxCalls: number;
  total: UsageTotals;
  byStep: Partial<Record<UsageStep | 'other', UsageTotals>>;
}

const empty = (): UsageTotals => ({ calls: 0, tokens: 0, costUsd: 0 });

/**
 * Counts every Claude call in a run and stops the run once it has used
 * `maxTokens` tokens, a fairer cap than counting calls. Wrap the real call
 * with {@link UsageMeter.wrap} and hand the result to the engine as its {@link Ask}.
 */
export class UsageMeter {
  private readonly total = empty();
  private readonly byStep: UsageReport['byStep'] = {};

  constructor(readonly maxTokens: number) {}

  wrap(call: (request: AskClaudeRequest) => Promise<ClaudeAnswer>): Ask {
    return async (request) => {
      if (this.total.tokens >= this.maxTokens) {
        throw new UsageLimitError(
          `Usage cap reached: ${this.total.tokens} of ${this.maxTokens} tokens this run. ` +
            `Next call would have been ${request.label ?? request.step ?? 'a model call'}. ` +
            'Raise usage.maxPerRun in qa.config.yaml or run fewer tickets.',
        );
      }
      const answer = await call(request);
      this.record(request.step ?? 'other', answer);
      return answer.text;
    };
  }

  report(): UsageReport {
    return {
      maxCalls: this.maxTokens,
      total: { ...this.total },
      byStep: structuredClone(this.byStep),
    };
  }

  private record(step: UsageStep | 'other', answer: ClaudeAnswer): void {
    const { input, output, cacheRead, cacheCreation } = answer.tokens;
    const tokens = input + output + cacheRead + cacheCreation;
    const totals = (this.byStep[step] ??= empty());
    for (const target of [this.total, totals]) {
      target.calls += 1;
      target.tokens += tokens;
      target.costUsd += answer.costUsd ?? 0;
    }
  }
}
