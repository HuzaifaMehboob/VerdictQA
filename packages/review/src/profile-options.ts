import type { ContextSource } from '@qa/context';
import type { McpServerConfig } from '@qa/engine';
import type { ReviewContextOptions } from './context';
import { gitHistory } from './git-source';
import type { LevelProfile } from './level';
import type { ReviewDiffOptions } from './review';

/**
 * A level's profile as `reviewDiff` options. The worker and the eval harness both
 * build their reviews here, so what the eval measures is what a PR gets.
 */
export function profileOptions(
  profile: LevelProfile,
  models: Record<LevelProfile['model'], string>,
): Required<
  Pick<
    ReviewDiffOptions,
    'model' | 'verifyModel' | 'maxCalls' | 'maxTurns' | 'maxInline' | 'strictness'
  >
> {
  return {
    model: models[profile.model],
    verifyModel: models[profile.verifyModel],
    maxCalls: profile.maxCalls,
    maxTurns: profile.maxTurns,
    maxInline: profile.maxInline,
    strictness: profile.strictness,
  };
}

/** A level's context pack settings over a code source, with the checkout's history. */
export function contextOptions(
  { context }: LevelProfile,
  input: {
    source: ContextSource;
    mcpServers?: Record<string, McpServerConfig>;
    repoDir: string;
    baseSha: string;
  },
): ReviewContextOptions {
  const { source, mcpServers, repoDir, baseSha } = input;
  return {
    source,
    ...(mcpServers && { mcpServers }),
    maxTokens: context.maxTokens,
    callersPerSymbol: context.callersPerSymbol,
    testsPerSymbol: context.testsPerSymbol,
    repoMapTokens: context.repoMapTokens,
    ...(context.historyCommits > 0 && {
      history: () => gitHistory({ repoDir, baseSha, commits: context.historyCommits }),
    }),
  };
}
