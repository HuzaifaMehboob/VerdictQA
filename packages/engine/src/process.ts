import { spawn } from 'node:child_process';

export interface ProcessResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export interface ProcessOptions {
  cwd: string;
  /** Written to stdin, which is then closed. */
  input?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

/** Runs a command to completion. Injected in tests so no real process starts. */
export type ProcessRunner = (
  command: string,
  args: string[],
  options: ProcessOptions,
) => Promise<ProcessResult>;

export class ProcessTimeoutError extends Error {
  override name = 'ProcessTimeoutError';
}

/** What any child process needs to start: search path, home, temp, locale, proxy and Windows system folders. */
const SYSTEM_ENV = new Set([
  'PATH',
  'HOME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'SYSTEMROOT',
  'COMSPEC',
  'TEMP',
  'TMP',
  'TMPDIR',
  'LANG',
  'LC_ALL',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'NODE_EXTRA_CA_CERTS',
]);

/**
 * The system variables plus the ones `keep` accepts, and nothing else: a child
 * that runs model-written or PR-influenced work never sees the app's secrets.
 */
export function childEnv(
  keep: (name: string) => boolean,
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(([name]) => SYSTEM_ENV.has(name.toUpperCase()) || keep(name)),
  );
}

/** Spawns without a shell, collects stdout/stderr as text, and kills the process on timeout. */
export const runProcess: ProcessRunner = (command, args, { cwd, input, env, timeoutMs }) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env, windowsHide: true, stdio: 'pipe' });
    let stdout = '';
    let stderr = '';
    const timer =
      timeoutMs === undefined
        ? undefined
        : setTimeout(() => {
            child.kill();
            reject(
              new ProcessTimeoutError(`${command} did not finish within ${timeoutMs / 1000}s.`),
            );
          }, timeoutMs);

    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });

    // A child that exits without reading its input (git often does) closes the pipe:
    // writing then fails with EPIPE. That is not a failure of the run, which 'close'
    // reports; any other stdin error is.
    child.stdin.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EPIPE') return;
      clearTimeout(timer);
      reject(error);
    });
    child.stdin.end(input ?? '', 'utf8');
  });
