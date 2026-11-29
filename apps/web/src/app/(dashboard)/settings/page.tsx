'use client';

import {
  repoSettingsSchema,
  settingsErrors,
  STRICTNESS,
  type RepoSettings,
} from '@qa/shared/settings';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { formatDate } from '@/components/run-status';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import {
  getRepos,
  getSettings,
  resetSettings,
  saveSettings,
  ValidationError,
  type SettingsResponse,
} from '@/lib/api';

const STEPS = [
  { key: 'parse', label: 'Parse', hint: 'reads the ticket into criteria' },
  { key: 'plan', label: 'Plan', hint: 'writes the Playwright tests' },
  { key: 'repair', label: 'Repair', hint: 'triages and fixes failing tests' },
  { key: 'summarize', label: 'Summarize', hint: 'writes the run report' },
] as const;

const MODELS = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-fable-5-2'];

const input = 'h-9 w-full rounded-md border bg-background px-3 text-sm';

/** The form keeps plain strings; lists are one entry per line. */
type Form = Record<(typeof STEPS)[number]['key'], string> & {
  maxPerRun: string;
  stagingUrl: string;
  productionUrls: string;
  smokePages: string;
  reviewEnabled: boolean;
  reviewOnPush: boolean;
  strictness: string;
  maxInline: string;
  ignorePaths: string;
  /** Empty = no monthly limit. */
  monthlyCalls: string;
};

const STRICTNESS_HINT = {
  low: 'only P0 inline',
  medium: 'P0 and P1 inline',
  high: 'P0, P1 and P2 inline',
} as const;

const toForm = (s: RepoSettings): Form => ({
  ...s.models,
  maxPerRun: String(s.usage.maxPerRun),
  stagingUrl: s.target.stagingUrl ?? '',
  productionUrls: s.target.productionUrls.join('\n'),
  smokePages: s.smoke.pages.join('\n'),
  reviewEnabled: s.review.enabled,
  reviewOnPush: s.review.onPush,
  strictness: s.review.strictness,
  maxInline: String(s.review.maxInline),
  ignorePaths: s.review.ignorePaths.join('\n'),
  monthlyCalls: s.review.monthlyCalls === undefined ? '' : String(s.review.monthlyCalls),
});

const lines = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

const fromForm = (f: Form) => ({
  models: { parse: f.parse, plan: f.plan, repair: f.repair, summarize: f.summarize },
  usage: { maxPerRun: Number(f.maxPerRun) },
  target: {
    ...(f.stagingUrl.trim() && { stagingUrl: f.stagingUrl.trim() }),
    productionUrls: lines(f.productionUrls),
  },
  smoke: { pages: lines(f.smokePages) },
  review: {
    enabled: f.reviewEnabled,
    onPush: f.reviewOnPush,
    strictness: f.strictness,
    maxInline: Number(f.maxInline),
    ignorePaths: lines(f.ignorePaths),
    ...(f.monthlyCalls.trim() && { monthlyCalls: Number(f.monthlyCalls) }),
  },
});

/** Settings per repo (QA-25), checked with the same schema the API uses. */
export default function SettingsPage() {
  const repos = useQuery({ queryKey: ['repos'], queryFn: getRepos });
  const [repo, setRepo] = useState('');
  // Default to the first switched-on repo once the list arrives.
  const selected =
    repo ||
    repos.data?.repos.find((r) => r.enabled)?.fullName ||
    repos.data?.repos[0]?.fullName ||
    '';

  return (
    <div className="max-w-3xl space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold">Settings</h1>
        <p className="text-sm text-muted-foreground">
          Models, usage cap and test URLs for one repo. Repos without their own settings use
          qa.config.yaml.
        </p>
      </div>

      {repos.isPending && <Skeleton className="h-9 w-72" />}
      {repos.data?.repos.length === 0 && (
        <p className="text-sm text-muted-foreground">
          No repositories yet. Install the App on a repository first.
        </p>
      )}
      {repos.data && repos.data.repos.length > 0 && (
        <select
          aria-label="Repository"
          className={`${input} max-w-sm`}
          value={selected}
          onChange={(e) => setRepo(e.target.value)}
        >
          {repos.data.repos.map((r) => (
            <option key={r.fullName} value={r.fullName}>
              {r.fullName}
              {r.enabled ? '' : ' (switched off)'}
            </option>
          ))}
        </select>
      )}

      {selected && <SettingsForm key={selected} repo={selected} />}
    </div>
  );
}

function SettingsForm({ repo }: { repo: string }) {
  const queryClient = useQueryClient();
  const queryKey = ['settings', repo];
  const current = useQuery({ queryKey, queryFn: () => getSettings(repo) });
  const [form, setForm] = useState<Form | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});

  // Load the form from the server, again after a save or reset.
  useEffect(() => {
    if (current.data) setForm(toForm(current.data.settings));
  }, [current.data]);

  const onSaved = (data: SettingsResponse) => {
    queryClient.setQueryData(queryKey, data);
    setErrors({});
  };
  const save = useMutation({
    mutationFn: (settings: RepoSettings) => saveSettings(repo, settings),
    onSuccess: onSaved,
    onError: (error) => error instanceof ValidationError && setErrors(error.errors),
  });
  const reset = useMutation({
    mutationFn: () => resetSettings(repo),
    onSuccess: () => {
      setErrors({});
      return queryClient.invalidateQueries({ queryKey });
    },
  });

  if (current.isError && current.error.name !== 'UnauthorizedError') {
    return (
      <p role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
        Could not load the settings: {current.error.message}
      </p>
    );
  }
  if (!form || !current.data) return <Skeleton className="h-96 w-full" />;

  const set =
    <K extends keyof Form>(key: K) =>
    (value: Form[K]) => {
      setForm({ ...form, [key]: value });
      save.reset();
    };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const parsed = repoSettingsSchema.safeParse(fromForm(form));
    if (!parsed.success) {
      setErrors(settingsErrors(parsed.error));
      return;
    }
    save.mutate(parsed.data);
  };

  // Errors for a list point at an entry (target.productionUrls.1); show them on the field.
  const error = (path: string) =>
    Object.entries(errors).find(([key]) => key === path || key.startsWith(`${path}.`))?.[1];

  const { source, updatedAt, updatedBy } = current.data;

  return (
    <form onSubmit={submit} className="space-y-8" noValidate>
      <p className="text-sm text-muted-foreground">
        {source === 'repo'
          ? `Saved for this repo${updatedBy ? ` by ${updatedBy}` : ''}${updatedAt ? ` on ${formatDate(updatedAt)}` : ''}.`
          : 'Showing the qa.config.yaml defaults; saving stores them for this repo.'}
      </p>

      <Fieldset title="Models" hint="The Claude model each step uses.">
        <datalist id="models">
          {MODELS.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
        {STEPS.map((step) => (
          <Field
            key={step.key}
            label={step.label}
            hint={step.hint}
            error={error(`models.${step.key}`)}
          >
            <input
              className={input}
              list="models"
              value={form[step.key]}
              onChange={(e) => set(step.key)(e.target.value)}
            />
          </Field>
        ))}
      </Fieldset>

      <Fieldset title="Usage cap">
        <Field
          label="Model calls per run"
          hint="The run stops before going past this."
          error={error('usage.maxPerRun')}
        >
          <input
            className={`${input} max-w-32`}
            type="number"
            min={1}
            value={form.maxPerRun}
            onChange={(e) => set('maxPerRun')(e.target.value)}
          />
        </Field>
      </Fieldset>

      <Fieldset
        title="Where to test"
        hint="PRs are tested on their Vercel preview, or on the staging URL when there is none."
      >
        <Field label="Staging URL" hint="Optional." error={error('target.stagingUrl')}>
          <input
            className={input}
            placeholder="https://staging.example.com"
            value={form.stagingUrl}
            onChange={(e) => set('stagingUrl')(e.target.value)}
          />
        </Field>
        <Field
          label="Production URLs"
          hint="One per line. The agent never tests these; allowing it is only possible in qa.config.yaml."
          error={error('target.productionUrls')}
        >
          <textarea
            className={`${input} h-20 py-2`}
            value={form.productionUrls}
            onChange={(e) => set('productionUrls')(e.target.value)}
          />
        </Field>
        <Field
          label="Smoke test pages"
          hint="One path per line, opened in smoke mode."
          error={error('smoke.pages')}
        >
          <textarea
            className={`${input} h-20 py-2`}
            value={form.smokePages}
            onChange={(e) => set('smokePages')(e.target.value)}
          />
        </Field>
      </Fieldset>

      <Fieldset
        title="Code review"
        hint="Reviews run on the verdictqa-review label or an @verdictqa review comment. Add .verdictqa/rules.md to the repo for team rules."
      >
        <label className="flex items-center justify-between gap-4">
          <span className="text-sm font-medium">Review code in this repo</span>
          <Switch checked={form.reviewEnabled} onCheckedChange={set('reviewEnabled')} />
        </label>
        <label className="flex items-center justify-between gap-4">
          <span className="text-sm font-medium">
            Review new commits
            <span className="ml-2 text-xs font-normal text-muted-foreground">
              while the PR has the label
            </span>
          </span>
          <Switch checked={form.reviewOnPush} onCheckedChange={set('reviewOnPush')} />
        </label>
        <Field
          label="Strictness"
          hint={STRICTNESS_HINT[form.strictness as keyof typeof STRICTNESS_HINT]}
          error={error('review.strictness')}
        >
          <select
            className={`${input} max-w-40`}
            value={form.strictness}
            onChange={(e) => set('strictness')(e.target.value)}
          >
            {STRICTNESS.map((level) => (
              <option key={level} value={level}>
                {level}
              </option>
            ))}
          </select>
        </Field>
        <Field
          label="Inline comments per review"
          hint="The rest are listed in the summary."
          error={error('review.maxInline')}
        >
          <input
            className={`${input} max-w-32`}
            type="number"
            min={1}
            max={50}
            value={form.maxInline}
            onChange={(e) => set('maxInline')(e.target.value)}
          />
        </Field>
        <Field
          label="Model calls per month"
          hint="For code review in this repo. Leave empty for no limit."
          error={error('review.monthlyCalls')}
        >
          <input
            className={`${input} max-w-32`}
            type="number"
            min={1}
            placeholder="no limit"
            value={form.monthlyCalls}
            onChange={(e) => set('monthlyCalls')(e.target.value)}
          />
        </Field>
        <Field
          label="Ignore paths"
          hint="One glob per line, e.g. docs/** or *.sql. Never reviewed."
          error={error('review.ignorePaths')}
        >
          <textarea
            className={`${input} h-20 py-2`}
            value={form.ignorePaths}
            onChange={(e) => set('ignorePaths')(e.target.value)}
          />
        </Field>
      </Fieldset>

      {(save.isError || reset.isError) && !(save.error instanceof ValidationError) && (
        <p role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
          Could not {save.isError ? 'save' : 'reset'}: {(save.error ?? reset.error)?.message}
        </p>
      )}
      {Object.keys(errors).length > 0 && (
        <p role="alert" className="text-sm text-destructive">
          Some settings are not valid; see the fields above.
        </p>
      )}

      <div className="flex items-center gap-3">
        <Button type="submit" disabled={save.isPending}>
          Save
        </Button>
        {source === 'repo' && (
          <Button
            type="button"
            variant="outline"
            disabled={reset.isPending}
            onClick={() => reset.mutate()}
          >
            Reset to qa.config.yaml
          </Button>
        )}
        {save.isSuccess && (
          <span role="status" className="text-sm text-muted-foreground">
            Saved. The next run uses these settings.
          </span>
        )}
      </div>
    </form>
  );
}

function Fieldset({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <fieldset className="space-y-4">
      <legend className="mb-1 font-semibold">{title}</legend>
      {hint && <p className="-mt-3 text-sm text-muted-foreground">{hint}</p>}
      {children}
    </fieldset>
  );
}

function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: string;
  error?: string;
  children: ReactNode;
}) {
  return (
    <label className="block space-y-1.5">
      <span className="text-sm font-medium">{label}</span>
      {hint && <span className="ml-2 text-xs text-muted-foreground">{hint}</span>}
      {children}
      {error && <span className="block text-sm text-destructive">{error}</span>}
    </label>
  );
}
