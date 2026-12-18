export const MAX_GUESTS = 12;

export function clamp(value: number, max: number): number {
  return value > max ? max : value;
}

export const isWeekend = (day: number): boolean => day === 0 || day === 6;
