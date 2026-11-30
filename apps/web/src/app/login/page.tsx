import { CheckCircle2, FlaskConical, MessageSquareCode } from 'lucide-react';
import { ErrorMessage } from '@/components/page';
import { Button } from '@/components/ui/button';

const ERRORS: Record<string, string> = {
  state: 'The login link expired or was opened in another browser. Please try again.',
  github: 'GitHub did not accept the login. Please try again.',
  'no-installation':
    'Your GitHub account has no access to an installation of the VerdictQA app. Install the app on a repository first, or ask its owner to add you.',
};

const POINTS = [
  { icon: FlaskConical, text: 'Tests each PR against its Jira acceptance criteria' },
  { icon: MessageSquareCode, text: 'Reviews the diff and comments on real bugs' },
  { icon: CheckCircle2, text: 'One comment per PR, with screenshots and verdicts' },
];

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;
  return (
    <main className="grid min-h-svh place-items-center bg-muted/40 px-4 py-10">
      <div className="w-full max-w-sm space-y-6">
        <div className="flex items-center justify-center gap-2.5">
          <span className="grid size-9 place-items-center rounded-lg bg-brand text-brand-foreground">
            <svg viewBox="0 0 24 24" className="size-5" fill="none" aria-hidden>
              <path
                d="M5 12.5l4.2 4.2L19 7"
                stroke="currentColor"
                strokeWidth="2.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </span>
          <span className="text-xl font-semibold tracking-tight">VerdictQA</span>
        </div>

        <div className="space-y-6 rounded-xl border bg-card p-6 shadow-sm sm:p-8">
          <div className="space-y-1 text-center">
            <h1 className="text-lg font-semibold">Log in to the dashboard</h1>
            <p className="text-sm text-muted-foreground">
              Use the GitHub account that installed the app.
            </p>
          </div>
          {error && (
            <ErrorMessage>{ERRORS[error] ?? 'Login failed. Please try again.'}</ErrorMessage>
          )}
          <Button asChild className="w-full">
            {/* A plain link: the API redirects to GitHub, then back to the overview. */}
            <a href="/api/auth/github/login">
              <svg viewBox="0 0 16 16" className="size-4" fill="currentColor" aria-hidden>
                <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
              </svg>
              Log in with GitHub
            </a>
          </Button>
        </div>

        <ul className="space-y-2.5 px-2">
          {POINTS.map(({ icon: Icon, text }) => (
            <li key={text} className="flex items-center gap-2.5 text-sm text-muted-foreground">
              <Icon className="size-4 shrink-0" aria-hidden />
              {text}
            </li>
          ))}
        </ul>
      </div>
    </main>
  );
}
