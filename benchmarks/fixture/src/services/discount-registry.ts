export function applySeasonalDiscount(amount: number): number {
  return Math.round(amount * 0.9 * 100) / 100;
}

export function applyVipDiscount(amount: number): number {
  return Math.round(amount * 0.8 * 100) / 100;
}
