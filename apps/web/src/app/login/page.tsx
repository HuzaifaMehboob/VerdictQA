import { Button } from '@/components/ui/button';

const ERRORS: Record<string, string> = {
  state: 'The login link expired or was opened in another browser. Please try again.',
  github: 'GitHub did not accept the login. Please try again.',
  'no-installation':
    'Your GitHub account has no access to an installation of the VerdictQA app. Install the app on a repository first, or ask its owner to add you.',
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;
  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <div className="w-full max-w-sm space-y-6 rounded-lg border p-8 text-center">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold">VerdictQA</h1>
          <p className="text-sm text-muted-foreground">
            Tests your PRs against their Jira acceptance criteria.
          </p>
        </div>
        {error && (
          <p role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
            {ERRORS[error] ?? 'Login failed. Please try again.'}
          </p>
        )}
        <Button asChild className="w-full">
          {/* A plain link: the API redirects to GitHub, then back to /repos. */}
          <a href="/api/auth/github/login">Log in with GitHub</a>
        </Button>
      </div>
    </main>
  );
}
