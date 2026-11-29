/**
 * The GitHub REST calls the dashboard makes with a logged-in user's token.
 * With a GitHub App user token, /user/installations lists only installations
 * of this App that the user can access.
 */

export interface GitHubUser {
  id: number;
  login: string;
  avatar_url?: string;
}

export interface Installation {
  id: number;
  account: { login: string };
}

export interface InstallationRepo {
  full_name: string;
  private: boolean;
}

export class GitHubUnauthorizedError extends Error {
  override name = 'GitHubUnauthorizedError';
}

export class GitHubUserApi {
  constructor(private readonly fetchFn: typeof fetch = fetch) {}

  getUser(token: string): Promise<GitHubUser> {
    return this.request<GitHubUser>(token, '/user');
  }

  async listInstallations(token: string): Promise<Installation[]> {
    const items: Installation[] = [];
    for (let page = 1; ; page++) {
      const data = await this.request<{ installations: Installation[] }>(
        token,
        `/user/installations?per_page=100&page=${page}`,
      );
      items.push(...data.installations);
      if (data.installations.length < 100) return items;
    }
  }

  async listInstallationRepos(token: string, installationId: number): Promise<InstallationRepo[]> {
    const items: InstallationRepo[] = [];
    for (let page = 1; ; page++) {
      const data = await this.request<{ repositories: InstallationRepo[] }>(
        token,
        `/user/installations/${installationId}/repositories?per_page=100&page=${page}`,
      );
      items.push(...data.repositories);
      if (data.repositories.length < 100) return items;
    }
  }

  private async request<T>(token: string, pathAndQuery: string): Promise<T> {
    const response = await this.fetchFn(`https://api.github.com${pathAndQuery}`, {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
      },
      signal: AbortSignal.timeout(15_000),
    });
    if (response.status === 401)
      throw new GitHubUnauthorizedError('GitHub rejected the user token');
    if (!response.ok)
      throw new Error(`GitHub API returned ${response.status} for ${pathAndQuery.split('?')[0]}`);
    return (await response.json()) as T;
  }
}
