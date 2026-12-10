import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateTotal, createOrder, normalizeKey } from '../dist/index.js';

test('normalizeKey normalizes whitespace and case', () => {
  assert.equal(normalizeKey('  Hello   World '), 'hello_world');
});

test('createOrder builds normalized order id', () => {
  const order = createOrder('Pro Plan', 3);
  assert.deepEqual(order, {
    id: 'ord_pro_plan_3',
    sku: 'pro_plan',
    quantity: 3
  });
});

test('calculateTotal applies seasonal discount from registry', async () => {
  const total = await calculateTotal(100, 'Seasonal');
  assert.equal(total, 90);
});
