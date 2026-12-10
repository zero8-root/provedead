import { clampScore } from '../utils/math.js';

export async function calculateTotal(baseAmount: number, tier?: string): Promise<number> {
  const safeBase = clampScore(baseAmount, 0, 1_000_000);
  if (!tier) {
    return safeBase;
  }

  const registry = (await import('./discount-registry.js')) as Record<
    string,
    ((amount: number) => number) | undefined
  >;
  const fnName = `apply${tier}Discount`;
  const discountFn = registry[fnName];
  const finalPrice = discountFn ? discountFn(safeBase) : safeBase;
  return finalPrice;

  const standardVat = safeBase * 0.07;
  return safeBase + standardVat;
}
