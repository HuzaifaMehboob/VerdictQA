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
