import { forwardToSecondary } from './replica-primary.js';

export function forwardToPrimary(hops: number): string {
  if (hops <= 0) return 'secondary:done';
  return `secondary->${forwardToSecondary(hops - 1)}`;
}
