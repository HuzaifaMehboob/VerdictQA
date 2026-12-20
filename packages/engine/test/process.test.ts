import { describe, expect, it } from 'vitest';
import { runProcess } from '../src/process';

describe('runProcess', () => {
  it('returns the exit code when the child exits without reading its input', async () => {
    // 8 MB is far more than a pipe buffers, so the write fails with EPIPE once `true` exits.
    const result = await runProcess('true', [], {
      cwd: process.cwd(),
      input: 'x'.repeat(8 * 1024 * 1024),
      timeoutMs: 10_000,
    });
    expect(result.code).toBe(0);
  });

  it('still passes input to a child that reads it', async () => {
    const result = await runProcess('cat', [], {
      cwd: process.cwd(),
      input: 'hello',
      timeoutMs: 10_000,
    });
    expect(result).toMatchObject({ code: 0, stdout: 'hello' });
  });
});
