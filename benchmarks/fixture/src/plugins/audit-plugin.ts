export const name = 'audit';

export function run(payload: string): string {
  return `audited:${payload}`;
}
