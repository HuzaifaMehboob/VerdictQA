'use client';

import {
  repoSettingsSchema,
  settingsErrors,
  LEVELS,
  type Level,
  type RepoSettings,
} from '@qa/shared/settings';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, FolderGit2 } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { EmptyState, ErrorMessage, PageBody, PageHeader, RepoSelect } from '@/components/page';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field, FieldGroup, SwitchField } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import {
  getRepos,
  getSettings,
  resetSettings,
  saveSettings,
  ValidationError,
  type SettingsResponse,
} from '@/lib/api';
import { formatDate } from '@/lib/format';

const STEPS = [
  { key: 'parse', label: 'Parse', hint: 'reads the ticket into criteria' },
  { key: 'plan', label: 'Plan', hint: 'writes the Playwright tests' },
  { key: 'repair', label: 'Repair', hint: 'triages and fixes failing tests' },
  { key: 'summarize', label: 'Summarize', hint: 'writes the run report' },
] as const;

const MODELS = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-fable-5-2'];

/** The form keeps plain strings; lists are one entry per line. */
type Form = Record<(typeof STEPS)[number]['key'], string> & {
  maxPerRun: string;
  stagingUrl: string;
  productionUrls: string;
  smokePages: string;
  reviewEnabled: boolean;
  reviewOnPush: boolean;
  maxLevel: Level;
  minLevel: Level;
  autoLevel: boolean;
  allowPrRequests: boolean;
  ignorePaths: string;
  /** Empty = no monthly limit. */
  monthlyCalls: string;
};

const toForm = (s: RepoSettings): Form => ({
  ...s.models,
  maxPerRun: String(s.usage.maxPerRun),
  stagingUrl: s.target.stagingUrl ?? '',
  productionUrls: s.target.productionUrls.join('\n'),
  smokePages: s.smoke.pages.join('\n'),
  reviewEnabled: s.review.enabled,
  reviewOnPush: s.review.onPush,
  maxLevel: s.review.maxLevel,
  minLevel: s.review.minLevel,
  autoLevel: s.review.autoLevel,
  allowPrRequests: s.review.allowPrRequests,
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
    maxLevel: f.maxLevel,
    minLevel: f.minLevel,
    autoLevel: f.autoLevel,
    allowPrRequests: f.allowPrRequests,
    ignorePaths: lines(f.ignorePaths),
    ...(f.monthlyCalls.trim() && { monthlyCalls: Number(f.monthlyCalls) }),
  },
});

/** Settings per repo, checked with the same schema the API uses. */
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
    <PageBody>
      <PageHeader
        title="Settings"
        description="Models, limits, test URLs and code review for one repository. A repository without its own settings uses qa.config.yaml."
        actions={
          repos.data &&
          repos.data.repos.length > 0 && (
            <RepoSelect
              repos={repos.data.repos}
              value={selected}
              onChange={setRepo}
              className="w-full"
            />
          )
        }
      />

      {repos.isPending && <Skeleton className="h-96 w-full rounded-xl" />}
      {repos.data?.repos.length === 0 && (
        <Card>
          <EmptyState icon={FolderGit2} title="No repositories yet">
            Install the GitHub App on a repository first.
          </EmptyState>
        </Card>
      )}

      {selected && <SettingsForm key={selected} repo={selected} />}
    </PageBody>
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
    return <ErrorMessage>Could not load the settings: {current.error.message}</ErrorMessage>;
  }
  if (!form || !current.data) return <Skeleton className="h-96 w-full rounded-xl" />;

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
    <form onSubmit={submit} noValidate className="grid gap-6">
      <Card className="gap-0 px-5 py-6 md:px-8 md:py-8">
        <div className="mb-8 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          {source === 'repo' ? (
            <>
              <Badge variant="secondary">Repository settings</Badge>
              <span>
                Saved{updatedBy ? ` by ${updatedBy}` : ''}
                {updatedAt ? ` on ${formatDate(updatedAt)}` : ''}.
              </span>
            </>
          ) : (
            <>
              <Badge variant="outline">Defaults</Badge>
              <span>
                Showing the qa.config.yaml defaults. Saving stores them for this repository.
              </span>
            </>
          )}
        </div>

        <FieldGroup title="Models" description="The Claude model each step of a test run uses.">
          <datalist id="models">
            {MODELS.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
          <div className="grid gap-5 sm:grid-cols-2">
            {STEPS.map((step) => (
              <Field
                key={step.key}
                label={step.label}
                hint={step.hint}
                error={error(`models.${step.key}`)}
              >
                {(props) => (
                  <Input
                    {...props}
                    list="models"
                    value={form[step.key]}
                    onChange={(e) => set(step.key)(e.target.value)}
                  />
                )}
              </Field>
            ))}
          </div>
        </FieldGroup>

        <FieldGroup
          title="Usage cap"
          description="Stops a run before it goes past this many model calls."
        >
          <Field label="Model calls per run" error={error('usage.maxPerRun')}>
            {(props) => (
              <Input
                {...props}
                className="sm:max-w-40"
                type="number"
                inputMode="numeric"
                min={1}
                value={form.maxPerRun}
                onChange={(e) => set('maxPerRun')(e.target.value)}
              />
            )}
          </Field>
        </FieldGroup>

        <FieldGroup
          title="Where to test"
          description="PRs are tested on their Vercel preview, or on the staging URL when there is none."
        >
          <Field label="Staging URL" hint="Optional." error={error('target.stagingUrl')}>
            {(props) => (
              <Input
                {...props}
                type="url"
                placeholder="https://staging.example.com"
                value={form.stagingUrl}
                onChange={(e) => set('stagingUrl')(e.target.value)}
              />
            )}
          </Field>
          <Field
            label="Production URLs"
            hint="One per line. The agent never runs full tests here; only qa.config.yaml can allow it."
            error={error('target.productionUrls')}
          >
            {(props) => (
              <Textarea
                {...props}
                className="font-mono text-xs"
                value={form.productionUrls}
                onChange={(e) => set('productionUrls')(e.target.value)}
              />
            )}
          </Field>
          <Field
            label="Smoke test pages"
            hint="One path per line, opened in smoke mode."
            error={error('smoke.pages')}
          >
            {(props) => (
              <Textarea
                {...props}
                className="font-mono text-xs"
                value={form.smokePages}
                onChange={(e) => set('smokePages')(e.target.value)}
              />
            )}
          </Field>
        </FieldGroup>

        <FieldGroup
          title="Code review"
          description={
            <>
              Reviews run on the <code>verdictqa-review</code> label or an{' '}
              <code>@verdictqa review</code> comment. Add <code>.verdictqa/rules.md</code> to the
              repository for team rules.
            </>
          }
        >
          <SwitchField label="Review code in this repository">
            {(props) => (
              <Switch
                {...props}
                checked={form.reviewEnabled}
                onCheckedChange={set('reviewEnabled')}
              />
            )}
          </SwitchField>
          <SwitchField label="Review new commits" hint="While the PR has the label.">
            {(props) => (
              <Switch
                {...props}
                checked={form.reviewOnPush}
                onCheckedChange={set('reviewOnPush')}
              />
            )}
          </SwitchField>
          <div className="grid gap-5 sm:grid-cols-2">
            <Field
              label="Maximum level"
              hint="VerdictQA never reviews above this level"
              error={error('review.maxLevel')}
            >
              {(props) => (
                <Select value={form.maxLevel} onValueChange={set('maxLevel')}>
                  <SelectTrigger {...props}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {LEVELS.map((level) => (
                      <SelectItem key={level} value={level} className="capitalize">
                        {level}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </Field>
            <Field
              label="Minimum level"
              hint="VerdictQA never reviews below this level"
              error={error('review.minLevel')}
            >
              {(props) => (
                <Select value={form.minLevel} onValueChange={set('minLevel')}>
                  <SelectTrigger {...props}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {LEVELS.map((level) => (
                      <SelectItem key={level} value={level} className="capitalize">
                        {level}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </Field>
            <Field
              label="Model calls per month"
              hint="For code review here. Empty means no limit."
              error={error('review.monthlyCalls')}
            >
              {(props) => (
                <Input
                  {...props}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  placeholder="No limit"
                  value={form.monthlyCalls}
                  onChange={(e) => set('monthlyCalls')(e.target.value)}
                />
              )}
            </Field>
          </div>
          <SwitchField label="Auto level" hint="Off: use the maximum when the PR asks for nothing.">
            {(props) => (
              <Switch {...props} checked={form.autoLevel} onCheckedChange={set('autoLevel')} />
            )}
          </SwitchField>
          <SwitchField
            label="Allow PR requests"
            hint="A label or comment on the PR can ask for a level."
          >
            {(props) => (
              <Switch
                {...props}
                checked={form.allowPrRequests}
                onCheckedChange={set('allowPrRequests')}
              />
            )}
          </SwitchField>
          <Field
            label="Ignore paths"
            hint="One glob per line, e.g. docs/** or *.sql. Never reviewed."
            error={error('review.ignorePaths')}
          >
            {(props) => (
              <Textarea
                {...props}
                className="font-mono text-xs"
                value={form.ignorePaths}
                onChange={(e) => set('ignorePaths')(e.target.value)}
              />
            )}
          </Field>
        </FieldGroup>
      </Card>

      {(save.isError || reset.isError) && !(save.error instanceof ValidationError) && (
        <ErrorMessage>
          Could not {save.isError ? 'save' : 'reset'}: {(save.error ?? reset.error)?.message}
        </ErrorMessage>
      )}
      {Object.keys(errors).length > 0 && (
        <ErrorMessage>Some settings are not valid. See the fields marked above.</ErrorMessage>
      )}

      <div className="sticky bottom-0 z-10 -mx-4 flex flex-wrap items-center gap-3 border-t bg-background/90 px-4 py-3 backdrop-blur md:-mx-6 md:px-6 lg:-mx-8 lg:px-8">
        <Button type="submit" disabled={save.isPending}>
          {save.isPending ? 'Saving…' : 'Save settings'}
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
          <span
            role="status"
            className="inline-flex items-center gap-1.5 text-sm text-muted-foreground"
          >
            <CheckCircle2 className="size-4 text-status-good" aria-hidden />
            Saved. The next run uses these settings.
          </span>
        )}
      </div>
    </form>
  );
}
