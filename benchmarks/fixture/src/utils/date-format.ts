export function formatIsoSlashDate(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}/${month}/${day}`;
}

export function formatOrderCode(orderId: number): string {
  return `ORD-${String(orderId).padStart(8, '0')}`;
}
