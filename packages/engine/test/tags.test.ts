import { describe, expect, it } from 'vitest';
import { assertSafeTarget, TargetError } from '../src/target';
import { criterionTag, parseCriterionTag, tagTestTitle, taggedTitle } from '../src/tags';

const ref = { ticketKey: 'PD-1', criterionId: 'AC2' };

describe('criterion tags', () => {
  it('builds and parses "[KEY#ID]" tags', () => {
    expect(criterionTag(ref)).toBe('[PD-1#AC2]');
    expect(parseCriterionTag('[PD-1#AC2] Add is disabled')).toEqual({
      ref,
      title: 'Add is disabled',
    });
    expect(parseCriterionTag('no tag here')).toEqual({ title: 'no tag here' });
  });

  it('drops an id prefix the model added, and never doubles the tag', () => {
    expect(taggedTitle(ref, 'AC2: Add is disabled')).toBe('[PD-1#AC2] Add is disabled');
    expect(taggedTitle(ref, '[PD-1#AC2] Add is disabled')).toBe('[PD-1#AC2] Add is disabled');
    expect(taggedTitle(ref, '')).toBe('[PD-1#AC2] AC2');
  });

  it('rewrites the title literal of the first test() call', () => {
    const code = `test('AC2: it\\'s disabled', async ({ page }) => {\n  await page.goto('/');\n});`;
    expect(tagTestTitle(code, ref)).toBe(
      `test("[PD-1#AC2] it's disabled", async ({ page }) => {\n  await page.goto('/');\n});`,
    );
    expect(tagTestTitle('test("Add is disabled", async () => {});', ref)).toBe(
      'test("[PD-1#AC2] Add is disabled", async () => {});',
    );
  });

  it('refuses titles that are not plain string literals', () => {
    expect(tagTestTitle('test(`AC2: ${name}`, async () => {});', ref)).toBeUndefined();
  });
});

describe('assertSafeTarget', () => {
  const target = { stagingUrl: 'https://staging.example.com', allowProduction: false };

  it.each([
    'http://localhost:5173',
    'http://127.0.0.1:3000/app',
    'https://staging.example.com/some/page',
    'https://qa-demo-git-bug-delete-me.vercel.app',
  ])('allows %s', (url) => {
    expect(() => assertSafeTarget(url, target)).not.toThrow();
  });

  it('refuses anything else unless allowProduction is set', () => {
    expect(() => assertSafeTarget('https://example.com', target)).toThrow(TargetError);
    expect(() => assertSafeTarget('https://example.com', target)).toThrow(/allowProduction/);
    expect(() =>
      assertSafeTarget('https://example.com', { ...target, allowProduction: true }),
    ).not.toThrow();
  });

  it('rejects invalid URLs', () => {
    expect(() => assertSafeTarget('not a url', target)).toThrow(/not a valid URL/);
  });
});
