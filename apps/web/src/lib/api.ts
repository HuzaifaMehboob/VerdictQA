import type { RepoSettings } from '@qa/shared/settings';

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
    // Fastify rejects a JSON content type with an empty body (POST /runs/:id/rerun).
    headers: { ...(init.body && { 'Content-Type': 'application/json' }), ...init.headers },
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

export type Outcome = 'passed' | 'real_bug' | 'attention';

export interface RunSummary {
  id: number;
  repo: string;
  pr: number;
  ticket: string;
  sha: string;
  url: string;
  status: 'running' | 'finished' | 'crashed';
  outcome: Outcome | null;
  passed: number | null;
  total: number | null;
  usage: { calls: number; tokens: number | null; costUsd: number | null } | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface RunsPage {
  runs: RunSummary[];
  total: number;
  page: number;
  pageSize: number;
}

export interface RunResult {
  criterionId: string | null;
  text: string;
  status: 'pass' | 'fail' | 'skip';
  verdict: 'real_bug' | 'broken_test' | 'unknown' | null;
  reason: string | null;
  repaired: boolean | null;
  durationMs: number;
  screenshots: { path: string; url: string | null }[];
  code: string | null;
}

export interface RunDetail extends RunSummary {
  error: string | null;
  engineRunId: string | null;
  prUrl: string;
  ticketUrl: string;
  usageByStep: Record<string, { calls: number; tokens: number; costUsd: number }> | null;
  results: RunResult[];
}

export interface RunFilters {
  repo?: string;
  ticket?: string;
  result?: string;
  page?: number;
}

export interface ReviewFinding {
  id: number;
  path: string;
  line: number;
  severity: 'P0' | 'P1' | 'P2';
  title: string;
  body: string;
  inline: boolean;
  kind: string | null;
  thumbsUp: number;
  thumbsDown: number;
  /** Whether a later commit changed the finding's file (known once the PR closes). */
  addressed: boolean | null;
}

export interface ReviewItem {
  id: number;
  repo: string;
  pr: number;
  trigger: 'label' | 'comment' | 'push' | 'closed';
  status: 'queued' | 'running' | 'done' | 'failed';
  headSha: string | null;
  summary: string | null;
  confidence: number | null;
  /** How deep the review went, and why; all null for reviews from before levels. */
  level: string | null;
  levelSource: string | null;
  autoScore: number | null;
  autoReasons: string[] | null;
  reviewUrl: string | null;
  usage: { calls: number; costUsd: number } | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
  findings: ReviewFinding[];
}

export interface ReviewsPage {
  reviews: ReviewItem[];
  total: number;
  page: number;
  pageSize: number;
}

export interface SettingsResponse {
  settings: RepoSettings;
  source: 'repo' | 'config';
  updatedAt?: string;
  updatedBy?: string;
}

/** A 400 from saving settings, with a message per field. */
export class ValidationError extends Error {
  constructor(readonly errors: Record<string, string>) {
    super('Some settings are not valid');
  }
}

export interface OverviewTotals {
  prsTested: number;
  prsReviewed: number;
  runs: number;
  reviews: number;
  calls: number;
  tokens: number;
  costUsd: number;
  realBugs: number;
  findings: number;
  criteriaPassed: number;
  criteriaTotal: number;
}

export interface Overview {
  days: number;
  current: OverviewTotals;
  previous: OverviewTotals;
  daily: { date: string; runs: number; reviews: number; costUsd: number }[];
  outcomes: { passed: number; real_bug: number; attention: number; crashed: number };
  severity: { P0: number; P1: number; P2: number };
  recent: {
    type: 'run' | 'review';
    id: number;
    repo: string;
    pr: number;
    status: string;
    detail: string;
    at: string;
  }[];
}

export const getOverview = (days: number) => api<Overview>(`/overview?days=${days}`);
export const getMeta = () => api<{ creditValueUsd: number }>('/meta');

export const getRuns = (filters: RunFilters) => {
  const query = new URLSearchParams(
    Object.entries(filters)
      .filter(([, value]) => value !== undefined && value !== '')
      .map(([key, value]) => [key, String(value)]),
  );
  return api<RunsPage>(`/runs?${query}`);
};
export const getRun = (id: number) => api<RunDetail>(`/runs/${id}`);
export const getReviews = ({ repo, page }: { repo?: string; page?: number }) => {
  const query = new URLSearchParams();
  if (repo) query.set('repo', repo);
  if (page && page > 1) query.set('page', String(page));
  return api<ReviewsPage>(`/reviews?${query}`);
};
export const rerun = (id: number) =>
  api<{ jobId: number }>(`/runs/${id}/rerun`, { method: 'POST' });

export const getSettings = (repo: string) => api<SettingsResponse>(`/repos/${repo}/settings`);
export const resetSettings = (repo: string) =>
  api<void>(`/repos/${repo}/settings`, { method: 'DELETE' });
export async function saveSettings(repo: string, settings: RepoSettings) {
  const response = await fetch(`/api/repos/${repo}/settings`, {
    method: 'PUT',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(settings),
  });
  if (response.status === 401) throw new UnauthorizedError('Log in with GitHub first');
  const body = await response.json();
  if (response.status === 400 && body.errors) throw new ValidationError(body.errors);
  if (!response.ok) throw new Error(body.message ?? `Request failed (${response.status})`);
  return body as SettingsResponse;
}

export const getMe = () => api<Me>('/auth/me');
export const getRepos = () => api<ReposResponse>('/repos');
export const setRepoEnabled = (fullName: string, enabled: boolean) =>
  api<Repo>(`/repos/${fullName}`, { method: 'PATCH', body: JSON.stringify({ enabled }) });
export const logout = () => api<void>('/auth/logout', { method: 'POST' });
