import { describe, expect, it } from 'vitest';
import { parseConfig, repoSettingsFrom, withRepoSettings } from '../src/index';
import { repoSettingsSchema, settingsErrors } from '../src/settings';

const config = parseConfig({
  models: { parse: 'haiku', plan: 'opus', repair: 'sonnet', summarize: 'haiku' },
  usage: { maxPerRun: 50 },
  target: { productionUrls: ['https://prod.example.com'], allowProduction: false },
  jira: { baseUrl: 'https://example.atlassian.net', email: 'qa@example.com' },
});

const settings = {
  models: { parse: 'haiku', plan: 'sonnet', repair: 'sonnet', summarize: 'haiku' },
  usage: { maxPerRun: 10 },
  target: {
    stagingUrl: 'https://staging.example.com',
    productionUrls: ['https://prod.example.com'],
  },
  smoke: { pages: ['/', '/items'] },
};

describe('repoSettingsSchema', () => {
  it('accepts valid settings, filling in review defaults for settings saved before week 15', () => {
    expect(repoSettingsSchema.parse(settings)).toEqual({
      ...settings,
      review: {
        enabled: true,
        onPush: true,
        maxLevel: 'medium',
        minLevel: 'low',
        autoLevel: true,
        allowPrRequests: true,
        ignorePaths: [],
      },
    });
  });

  it('checks the review settings', () => {
    const review = {
      enabled: false,
      onPush: false,
      maxLevel: 'high',
      minLevel: 'medium',
      autoLevel: false,
      allowPrRequests: false,
      ignorePaths: ['docs/**'],
      monthlyCalls: 200,
    };
    expect(repoSettingsSchema.parse({ ...settings, review }).review).toEqual(review);
    const bad = repoSettingsSchema.safeParse({
      ...settings,
      review: { maxLevel: 'extreme', minLevel: 'none', ignorePaths: [' '], monthlyCalls: -1 },
    });
    expect(Object.keys(settingsErrors(bad.error!)).sort()).toEqual([
      'review.ignorePaths.0',
      'review.maxLevel',
      'review.minLevel',
      'review.monthlyCalls',
    ]);
  });

  it('drops the strictness and maxInline saved before review levels', () => {
    const old = { ...settings, review: { strictness: 'high', maxInline: 5 } };
    const { review } = repoSettingsSchema.parse(old);
    expect(review).not.toHaveProperty('strictness');
    expect(review).not.toHaveProperty('maxInline');
    expect(review.maxLevel).toBe('high');
  });

  it('keeps an explicit maximum over an old strictness, and maps other old values to the default', () => {
    const set = (review: object) => repoSettingsSchema.parse({ ...settings, review }).review;
    expect(set({ strictness: 'high', maxLevel: 'low' }).maxLevel).toBe('low');
    expect(set({ strictness: 'low' }).maxLevel).toBe('medium');
  });

  it('rejects a minimum level above the maximum, on the minimum field', () => {
    const result = repoSettingsSchema.safeParse({
      ...settings,
      review: { minLevel: 'high', maxLevel: 'medium' },
    });
    expect(settingsErrors(result.error!)).toEqual({
      'review.minLevel': 'must not be above the maximum level',
    });
  });

  it('gives a message per field for invalid settings', () => {
    const result = repoSettingsSchema.safeParse({
      ...settings,
      models: { ...settings.models, plan: ' ' },
      usage: { maxPerRun: 0 },
      target: { stagingUrl: 'ftp://x', productionUrls: ['not a url'] },
      smoke: { pages: ['items'] },
    });
    expect(result.success).toBe(false);
    expect(settingsErrors(result.error!)).toEqual({
      'models.plan': expect.stringContaining('model name'),
      'usage.maxPerRun': 'must be at least 1',
      'target.stagingUrl': 'must be an http(s) URL',
      'target.productionUrls.0': 'must be an http(s) URL',
      'smoke.pages.0': expect.stringContaining('must be a path'),
    });
  });

  it('cannot switch on production testing', () => {
    const result = repoSettingsSchema.safeParse({
      ...settings,
      target: { ...settings.target, allowProduction: true },
    });
    expect(result.success).toBe(false);
  });
});

describe('withRepoSettings', () => {
  it('uses the repo settings over the file, but always keeps allowProduction from the file', () => {
    const merged = withRepoSettings(
      { ...config, target: { ...config.target, allowProduction: true } },
      repoSettingsSchema.parse(settings),
    );
    expect(merged.models.plan).toBe('sonnet');
    expect(merged.usage.maxPerRun).toBe(10);
    expect(merged.target).toEqual({ ...settings.target, allowProduction: true });
    expect(merged.smoke.pages).toEqual(['/', '/items']);
    expect(merged.jira).toEqual(config.jira);
  });

  it('returns the file config when the repo has no settings', () => {
    expect(withRepoSettings(config, undefined)).toBe(config);
  });

  it('round-trips with repoSettingsFrom', () => {
    const fromFile = repoSettingsFrom(config);
    expect(repoSettingsSchema.parse(fromFile)).toEqual(fromFile);
    expect(withRepoSettings(config, fromFile)).toEqual(config);
  });
});
