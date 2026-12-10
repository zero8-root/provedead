export function handle(data: Record<string, unknown>): string {
  const id = String(data.id ?? 'unknown');
  return `invoice:${id}`;
}
