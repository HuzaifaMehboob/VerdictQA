import { describe, expect, it } from 'vitest';
import { CONFIDENCE_RANK, symbolId } from '../../src/core/types.js';

describe('core types', () => {
  it('builds symbol ids from path, kind and qualified name', () => {
    expect(symbolId('lib/booking-service.ts', 'method', 'BookingService.cancel')).toBe(
      'lib/booking-service.ts#method:BookingService.cancel',
    );
  });

  it('ranks exact above import-resolved above name-match', () => {
    expect(CONFIDENCE_RANK.exact).toBeGreaterThan(CONFIDENCE_RANK['import-resolved']);
    expect(CONFIDENCE_RANK['import-resolved']).toBeGreaterThan(CONFIDENCE_RANK['name-match']);
  });
});
