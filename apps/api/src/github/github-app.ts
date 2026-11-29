import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { App } from '@octokit/app';

/**
 * What the worker needs from GitHub, acting as the GitHub App installation
 * that sent the webhook. An interface so the worker can be tested without GitHub.
 */
export interface GitHubPort {
  /** Creates the agent's comment on the PR, or updates it if one exists. Returns its URL. */
  upsertComment(target: PrTarget, body: string): Promise<string>;
  /**
   * Downloads the files directly in `dir` at commit `sha` into `dest`.
   * Returns the written paths; none when the folder does not exist at that commit.
   */
  downloadDir(target: PrTarget, dir: string, dest: string): Promise<string[]>;
  /** The PR's title, description and head commit (for a code review). */
  getPullRequest(target: PullTarget): Promise<PullRequestInfo>;
  /** The PR's unified diff, exactly as GitHub shows it. */
  getPullDiff(target: PullTarget): Promise<string>;
  /** One text file at the commit, or undefined when it does not exist (e.g. .verdictqa/rules.md). */
  readFile(target: PrTarget, path: string): Promise<string | undefined>;
  /** A short-lived installation token, for cloning the repo at the PR's commit. */
  installationToken(installationId: number): Promise<string>;
  /** Posts one review (summary + inline comments) on the PR's head commit. Returns its URL. */
  createReview(target: PrTarget, review: NewPullReview): Promise<string>;
}

/** A PR without a known commit yet: what a review request starts from. */
export type PullTarget = Omit<PrTarget, 'sha'>;

export interface PullRequestInfo {
  title: string;
  description: string;
  headSha: string;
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
export const COMMENT_MARKER = '<!-- verdictqa:results -->';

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
      let existing: { id: number | bigint } | undefined;
      for (let page = 1; !existing; page++) {
        const { data } = await octokit.request(
          'GET /repos/{owner}/{repo}/issues/{issue_number}/comments',
          { owner, repo: name, issue_number: pr, per_page: 100, page },
        );
        existing = data.find((comment) => comment.body?.includes(COMMENT_MARKER));
        if (data.length < 100) break;
      }
      const response = existing
        ? await octokit.request('PATCH /repos/{owner}/{repo}/issues/comments/{comment_id}', {
            owner,
            repo: name,
            comment_id: Number(existing.id),
            body,
          })
        : await octokit.request('POST /repos/{owner}/{repo}/issues/{issue_number}/comments', {
            owner,
            repo: name,
            issue_number: pr,
            body,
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
      return { title: data.title, description: data.body ?? '', headSha: data.head.sha };
    },

    async getPullDiff({ repo, pr, installationId }) {
      const octokit = await client(installationId);
      const [owner, name] = repo.split('/') as [string, string];
      const { data } = await octokit.request('GET /repos/{owner}/{repo}/pulls/{pull_number}', {
        owner,
        repo: name,
        pull_number: pr,
        mediaType: { format: 'diff' },
      });
      return data as unknown as string;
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
  };
}
