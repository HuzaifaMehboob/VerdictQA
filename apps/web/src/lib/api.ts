/**
 * A small client for the NestJS API. The dashboard proxies /api/* to it (see
 * next.config.ts), so requests carry the session cookie on the same origin.
 */

export class UnauthorizedError extends Error {
  override name = 'UnauthorizedError';
}

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api${path}`, {
    ...init,
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...init.headers },
  });
  if (response.status === 401) throw new UnauthorizedError('Log in with GitHub first');
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { message?: string };
    throw new Error(body.message ?? `Request failed (${response.status})`);
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}

export interface Me {
  login: string;
  avatarUrl?: string;
}

export interface Repo {
  fullName: string;
  private: boolean;
  account: string;
  installationId: number;
  enabled: boolean;
}

export interface ReposResponse {
  installUrl?: string;
  repos: Repo[];
}

export const getMe = () => api<Me>('/auth/me');
export const getRepos = () => api<ReposResponse>('/repos');
export const setRepoEnabled = (fullName: string, enabled: boolean) =>
  api<Repo>(`/repos/${fullName}`, { method: 'PATCH', body: JSON.stringify({ enabled }) });
export const logout = () => api<void>('/auth/logout', { method: 'POST' });
