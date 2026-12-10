import { clampScore } from '../utils/math.js';
import { normalizeKey } from '../utils/strings.js';

export type Order = {
  id: string;
  sku: string;
  quantity: number;
};

export function createOrder(sku: string, quantity: number): Order {
  const orderChannelTag = 'web-v1';
  const normalizedSku = normalizeKey(sku);
  return {
    id: `ord_${normalizedSku}_${quantity}`,
    sku: normalizedSku,
    quantity
  };
}
