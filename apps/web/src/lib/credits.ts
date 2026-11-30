'use client';

import { useQuery } from '@tanstack/react-query';
import { getMeta } from './api';

/** Used until /meta answers; the same as the default in qa.config.yaml. */
const DEFAULT_CREDIT_VALUE_USD = 0.1;

/**
 * Usage in credits: 0.13, 2.4, 102. Small amounts keep two decimals so a
 * cheap run doesn't read as zero; bigger ones are whole numbers.
 */
export function formatCredits(costUsd: number | null | undefined, creditValueUsd: number): string {
  if (costUsd == null) return '–';
  const credits = costUsd / creditValueUsd;
  if (credits === 0) return '0';
  if (credits < 0.01) return '<0.01';
  const digits = credits < 1 ? 2 : credits < 10 ? 1 : 0;
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: digits }).format(credits);
}

/** Formats list-price cost as credits, with the credit value the API is configured with. */
export function useCredits() {
  const meta = useQuery({ queryKey: ['meta'], queryFn: getMeta, staleTime: Infinity });
  const value = meta.data?.creditValueUsd ?? DEFAULT_CREDIT_VALUE_USD;
  return {
    creditValueUsd: value,
    format: (costUsd: number | null | undefined) => formatCredits(costUsd, value),
  };
}
