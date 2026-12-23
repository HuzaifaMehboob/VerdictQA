import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { App } from '@octokit/app';
import type { Reaction } from '@qa/db';
import type { ReviewStatus } from '@qa/review';
import { COMMENT_MARKER, mergeComment, withReviewStatus } from './comment-sections';
import { diffFromFiles, type PullFile } from './diff-from-files';

/**
 * What the worker needs from GitHub, acting as the GitHub App installation
 * that sent the webhook. An interface so the worker can be tested without GitHub.
 */
export interface GitHubPort {
  /**
   * Creates the agent's one comment on the PR, or updates its section (QA, or
   * code review when the body starts with REVIEW_SECTION_MARKER). Returns its URL.
   */
  upsertComment(target: PrTarget, body: string): Promise<string>;
  /**
   * Downloads the files directly in `dir` at commit `sha` into `dest`.
   * Returns the written paths; none when the folder does not exist at that commit.
   */
  downloadDir(target: PrTarget, dir: string, dest: string): Promise<string[]>;
  /** The PR's title, description and head commit (for a code review). */
  getPullRequest(target: PullTarget): Promise<PullRequestInfo>;
  /**
   * The commit the PR branched from: what GitHub's PR diff compares the head to.
   * It is older than `baseSha` when the base branch has moved on since.
   */
  mergeBase(target: PullTarget, base: string, head: string): Promise<string>;
  /** The PR's unified diff, exactly as GitHub shows it. */
  getPullDiff(target: PullTarget): Promise<string>;
  /** One text file at the commit, or undefined when it does not exist (e.g. .verdictqa/rules.md). */
  readFile(target: PrTarget, path: string): Promise<string | undefined>;
  /** A short-lived installation token, for cloning the repo at the PR's commit. */
  installationToken(installationId: number): Promise<string>;
  /** Posts one review (summary + inline comments) on the PR's head commit. Returns its URL. */
  createReview(target: PrTarget, review: NewPullReview): Promise<string>;
  /** The URL of our review whose body holds `marker`, when it was posted. */
  findReview(target: PullTarget, marker: string): Promise<string | undefined>;
  /** The inline comments of one review, for reading their reactions later. */
  listReviewComments(
    target: PullTarget,
    reviewId: number,
  ): Promise<{ id: number; path: string; line: number | null }[]>;
  /** 👍 and 👎 on an inline review comment. */
  /** 👍/👎 on a review comment, with who made each and when; bots' reactions are left out. */
  getReactions(target: PullTarget, commentId: number): Promise<Reaction[]>;
  /** Files changed between two commits. */
  changedFiles(target: PullTarget, base: string, head: string): Promise<string[]>;
  /** An advisory check on the commit; needs the App's Checks permission. */
  createCheckRun(target: PrTarget, check: NewCheckRun): Promise<void>;
  /**
   * Sets the status line at the top of VerdictQA's review section (creating the
   * comment when there is none), keeping the results; a finished status also
   * unticks the Actions boxes.
   */
  setReviewStatus(target: PullTarget, status: ReviewStatus): Promise<void>;
}

export interface NewCheckRun {
  /** Advisory: never "failure", so it never blocks a merge on its own. */
  conclusion: 'success' | 'neutral';
  title: string;
  summary: string;
}

/** A PR without a known commit yet: what a review request starts from. */
export type PullTarget = Omit<PrTarget, 'sha'>;

export interface PullRequestInfo {
  title: string;
  description: string;
  headSha: string;
  /** The base branch's commit: path rules are read here, so a PR cannot edit its own rules. */
  baseSha: string;
  /** The head branch, for finding a Jira key. */
  branch: string;
  /** Label names, for `verdictqa:<level>` requests. */
  labels: string[];
}

export interface NewPullReview {
  body: string;
  /** Each on a new-side line of the diff. */
  comments: { path: string; line: number; body: string }[];
}

export interface PrTarget {
  /** owner/name */
  repo: string;
  pr: number;
  sha: string;
  installationId: number;
}

/** Marks the agent's own comment, so a new run updates it instead of adding another. */
export { COMMENT_MARKER, REVIEW_SECTION_MARKER } from './comment-sections';

/**
 * Masks secrets in everything VerdictQA posts on a PR, so a review or
 * comment that quotes one (by mistake or because a PR asked it to) never
 * makes it public.
 */
export function withMasking(github: GitHubPort, mask: (text: string) => string): GitHubPort {
  return {
    ...github,
    upsertComment: (target, body) => github.upsertComment(target, mask(body)),
    createReview: (target, { body, comments }) =>
      github.createReview(target, {
        body: mask(body),
        comments: comments.map((comment) => ({ ...comment, body: mask(comment.body) })),
      }),
    createCheckRun: (target, check) =>
      github.createCheckRun(target, {
        ...check,
        title: mask(check.title),
        summary: mask(check.summary),
      }),
  };
}

export function createGitHub({
  appId,
  privateKey,
}: {
  appId: string;
  privateKey: string;
}): GitHubPort {
  const app = new App({ appId, privateKey });
  const client = (installationId: number) => app.getInstallationOctokit(installationId);

  return {
    async upsertComment({ repo, pr, installationId }, body) {
      const octokit = await client(installationId);
      const [owner, name] = repo.split('/') as [string, string];
      const existing = await findOurComment(octokit, owner, name, pr);
      const merged = mergeComment(existing?.body ?? undefined, body);
      const response = existing
        ? await octokit.request('PATCH /repos/{owner}/{repo}/issues/comments/{comment_id}', {
            owner,
            repo: name,
            comment_id: Number(existing.id),
            body: merged,
          })
        : await octokit.request('POST /repos/{owner}/{repo}/issues/{issue_number}/comments', {
            owner,
            repo: name,
            issue_number: pr,
            body: merged,
          });
      return response.data.html_url;
    },

    async getPullRequest({ repo, pr, installationId }) {
      const octokit = await client(installationId);
      const [owner, name] = repo.split('/') as [string, string];
      const { data } = await octokit.request('GET /repos/{owner}/{repo}/pulls/{pull_number}', {
        owner,
        repo: name,
        pull_number: pr,
      });
      return {
        title: data.title,
        description: data.body ?? '',
        headSha: data.head.sha,
        baseSha: data.base.sha,
        branch: data.head.ref,
        labels: data.labels.map((label) => label.name),
      };
    },

    async mergeBase({ repo, installationId }, base, head) {
      const octokit = await client(installationId);
      const [owner, name] = repo.split('/') as [string, string];
      const { data } = await octokit.request('GET /repos/{owner}/{repo}/compare/{basehead}', {
        owner,
        repo: name,
        basehead: `${base}...${head}`,
        per_page: 1,
      });
      return data.merge_base_commit.sha;
    },

    async getPullDiff({ repo, pr, installationId }) {
      const octokit = await client(installationId);
      const [owner, name] = repo.split('/') as [string, string];
      try {
        const { data } = await octokit.request('GET /repos/{owner}/{repo}/pulls/{pull_number}', {
          owner,
          repo: name,
          pull_number: pr,
          mediaType: { format: 'diff' },
        });
        return data as unknown as string;
      } catch (error) {
        // GitHub refuses the .diff format past 20,000 lines; the files list still has each patch.
        if ((error as { status?: number }).status !== 406) throw error;
        const files: PullFile[] = [];
        // GitHub lists at most 3,000 files, 100 per page.
        for (let page = 1; page <= 30; page++) {
          const { data } = await octokit.request(
            'GET /repos/{owner}/{repo}/pulls/{pull_number}/files',
            { owner, repo: name, pull_number: pr, per_page: 100, page },
          );
          files.push(...data);
          if (data.length < 100) break;
        }
        return diffFromFiles(files);
      }
    },

    async readFile({ repo, sha, installationId }, filePath) {
      const octokit = await client(installationId);
      const [owner, name] = repo.split('/') as [string, string];
      try {
        const { data } = await octokit.request('GET /repos/{owner}/{repo}/contents/{path}', {
          owner,
          repo: name,
          path: filePath,
          ref: sha,
        });
        const file = data as { content?: string; encoding?: string };
        return file.encoding === 'base64' && file.content !== undefined
          ? Buffer.from(file.content, 'base64').toString('utf8')
          : undefined;
      } catch (error) {
        if ((error as { status?: number }).status === 404) return undefined;
        throw error;
      }
    },

    async installationToken(installationId) {
      const octokit = await client(installationId);
      const { token } = (await octokit.auth({ type: 'installation' })) as { token: string };
      return token;
    },

    async createReview({ repo, pr, sha, installationId }, { body, comments }) {
      const octokit = await client(installationId);
      const [owner, name] = repo.split('/') as [string, string];
      const { data } = await octokit.request(
        'POST /repos/{owner}/{repo}/pulls/{pull_number}/reviews',
        {
          owner,
          repo: name,
          pull_number: pr,
          commit_id: sha,
          body,
          event: 'COMMENT',
          comments: comments.map((comment) => ({ ...comment, side: 'RIGHT' as const })),
        },
      );
      return data.html_url;
    },

    async findReview({ repo, pr, installationId }, marker) {
      const octokit = await client(installationId);
      const [owner, name] = repo.split('/') as [string, string];
      for (let page = 1; ; page++) {
        const { data } = await octokit.request(
          'GET /repos/{owner}/{repo}/pulls/{pull_number}/reviews',
          { owner, repo: name, pull_number: pr, per_page: 100, page },
        );
        // Only an App's own review counts: a person could paste the marker.
        const found = data.find(
          (review) => review.user?.type === 'Bot' && review.body?.includes(marker),
        );
        if (found) return found.html_url;
        if (data.length < 100) return undefined;
      }
    },

    async listReviewComments({ repo, pr, installationId }, reviewId) {
      const octokit = await client(installationId);
      const [owner, name] = repo.split('/') as [string, string];
      // The PR-wide list carries each comment's line; the per-review list only has
      // the old diff position.
      const comments: { id: number; path: string; line: number | null }[] = [];
      for (let page = 1; ; page++) {
        const { data } = await octokit.request(
          'GET /repos/{owner}/{repo}/pulls/{pull_number}/comments',
          { owner, repo: name, pull_number: pr, per_page: 100, page },
        );
        for (const comment of data) {
          if (comment.pull_request_review_id !== reviewId) continue;
          comments.push({ id: Number(comment.id), path: comment.path, line: comment.line ?? null });
        }
        if (data.length < 100) return comments;
      }
    },

    async getReactions({ repo, installationId }, commentId) {
      const octokit = await client(installationId);
      const [owner, name] = repo.split('/') as [string, string];
      const { data } = await octokit.request(
        'GET /repos/{owner}/{repo}/pulls/comments/{comment_id}/reactions',
        { owner, repo: name, comment_id: commentId, per_page: 100 },
      );
      return data.flatMap((reaction) =>
        (reaction.content === '+1' || reaction.content === '-1') &&
        reaction.user &&
        reaction.user.type !== 'Bot'
          ? [{ user: reaction.user.login, content: reaction.content, at: reaction.created_at }]
          : [],
      );
    },

    async changedFiles({ repo, installationId }, base, head) {
      const octokit = await client(installationId);
      const [owner, name] = repo.split('/') as [string, string];
      const { data } = await octokit.request('GET /repos/{owner}/{repo}/compare/{basehead}', {
        owner,
        repo: name,
        basehead: `${base}...${head}`,
      });
      return (data.files ?? []).map((file) => file.filename);
    },

    async createCheckRun({ repo, sha, installationId }, { conclusion, title, summary }) {
      const octokit = await client(installationId);
      const [owner, name] = repo.split('/') as [string, string];
      await octokit.request('POST /repos/{owner}/{repo}/check-runs', {
        owner,
        repo: name,
        name: 'VerdictQA review',
        head_sha: sha,
        status: 'completed',
        conclusion,
        output: { title, summary },
      });
    },

    async downloadDir({ repo, sha, installationId }, dir, dest) {
      const octokit = await client(installationId);
      const [owner, name] = repo.split('/') as [string, string];
      let listing;
      try {
        listing = await octokit.request('GET /repos/{owner}/{repo}/contents/{path}', {
          owner,
          repo: name,
          path: dir,
          ref: sha,
        });
      } catch (error) {
        if ((error as { status?: number }).status === 404) return [];
        throw error;
      }
      const entries = Array.isArray(listing.data) ? listing.data : [];
      await mkdir(dest, { recursive: true });
      const written: string[] = [];
      for (const entry of entries.filter((e) => e.type === 'file')) {
        const file = await octokit.request('GET /repos/{owner}/{repo}/contents/{path}', {
          owner,
          repo: name,
          path: entry.path,
          ref: sha,
        });
        const data = file.data as { content?: string; encoding?: string };
        if (data.encoding !== 'base64' || data.content === undefined) continue;
        const target = path.join(dest, entry.name);
        await writeFile(target, Buffer.from(data.content, 'base64'));
        written.push(target);
      }
      return written;
    },

    async setReviewStatus({ repo, pr, installationId }, status) {
      const octokit = await client(installationId);
      const [owner, name] = repo.split('/') as [string, string];
      const existing = await findOurComment(octokit, owner, name, pr);
      const body = withReviewStatus(existing?.body ?? undefined, status);
      if (existing) {
        await octokit.request('PATCH /repos/{owner}/{repo}/issues/comments/{comment_id}', {
          owner,
          repo: name,
          comment_id: Number(existing.id),
          body,
        });
      } else {
        await octokit.request('POST /repos/{owner}/{repo}/issues/{issue_number}/comments', {
          owner,
          repo: name,
          issue_number: pr,
          body,
        });
      }
    },
  };
}

type Octokit = Awaited<ReturnType<App['getInstallationOctokit']>>;

/** VerdictQA's one comment on the PR (found by its marker), if it has posted one. */
async function findOurComment(
  octokit: Octokit,
  owner: string,
  name: string,
  pr: number,
): Promise<{ id: number | bigint; body?: string | null } | undefined> {
  for (let page = 1; ; page++) {
    const { data } = await octokit.request(
      'GET /repos/{owner}/{repo}/issues/{issue_number}/comments',
      { owner, repo: name, issue_number: pr, per_page: 100, page },
    );
    const found = data.find((comment) => comment.body?.includes(COMMENT_MARKER));
    if (found || data.length < 100) return found;
  }
}
