import { forwardToPrimary } from './replica-secondary.js';

export function forwardToSecondary(hops: number): string {
  if (hops <= 0) return 'primary:done';
  return `primary->${forwardToPrimary(hops - 1)}`;
}
