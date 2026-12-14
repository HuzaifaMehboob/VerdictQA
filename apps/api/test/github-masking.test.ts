import { describe, expect, it, vi } from 'vitest';
import { withMasking, type GitHubPort } from '../src/github/github-app';

describe('withMasking', () => {
  it('masks everything VerdictQA posts on a PR: comments, reviews and check runs', async () => {
    const github = {
      upsertComment: vi.fn(async () => 'url'),
      createReview: vi.fn(async () => 'url'),
      createCheckRun: vi.fn(async () => undefined),
    } as unknown as GitHubPort;
    const mask = (text: string) => text.replaceAll('s3cret', '[secret]');
    const masked = withMasking(github, mask);
    const target = { repo: 'o/r', pr: 1, sha: 'abc', installationId: 1 };

    await masked.upsertComment(target, 'leaked s3cret');
    await masked.createReview(target, {
      body: 'summary s3cret',
      comments: [{ path: 'a.ts', line: 1, body: 'finding s3cret' }],
    });
    await masked.createCheckRun(target, {
      conclusion: 'neutral',
      title: 't s3cret',
      summary: 's3cret',
    });

    expect(github.upsertComment).toHaveBeenCalledWith(target, 'leaked [secret]');
    expect(github.createReview).toHaveBeenCalledWith(target, {
      body: 'summary [secret]',
      comments: [{ path: 'a.ts', line: 1, body: 'finding [secret]' }],
    });
    expect(github.createCheckRun).toHaveBeenCalledWith(target, {
      conclusion: 'neutral',
      title: 't [secret]',
      summary: '[secret]',
    });
  });
});
