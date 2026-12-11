import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePaymentHistoryMethod } from '../src/services/paymentHistory';
import { sharedExpenseTargets, splitExpenseAmount } from '../src/services/expenseSplit';

test('payment-history method filter accepts only allow-listed methods per section', () => {
  assert.equal(parsePaymentHistoryMethod('restaurant', undefined), null);
  assert.equal(parsePaymentHistoryMethod('restaurant', ''), null);
  for (const method of ['CASH', 'AIRTEL_MONEY', 'TNM_MPAMBA', 'BANK', 'CREDIT', 'MEAL_CARD', 'STAFF_MEAL', 'PAYCHANGU'])
    assert.equal(parsePaymentHistoryMethod('restaurant', method), method);
  assert.equal(parsePaymentHistoryMethod('grocery', 'CREDIT'), 'CREDIT');
  assert.equal(parsePaymentHistoryMethod('grocery', 'PAYCHANGU'), 'PAYCHANGU');
  assert.equal(parsePaymentHistoryMethod('grocery', 'STAFF_MEAL'), undefined);
  assert.equal(parsePaymentHistoryMethod('grocery', 'MEAL_CARD'), undefined);
  assert.equal(parsePaymentHistoryMethod('restaurant', 'OTHER'), undefined);
  assert.equal(parsePaymentHistoryMethod('restaurant', 'cash'), undefined);
  assert.equal(parsePaymentHistoryMethod('restaurant', "CASH' OR '1'='1"), undefined);
  assert.equal(parsePaymentHistoryMethod('restaurant', ['CASH']), undefined);
});

test('hostel payment-history filter matches the rent receipt payment methods', () => {
  assert.equal(parsePaymentHistoryMethod('hostel', undefined), null);
  for (const method of ['CASH', 'AIRTEL_MONEY', 'TNM_MPAMBA', 'BANK', 'OTHER', 'PAYCHANGU'])
    assert.equal(parsePaymentHistoryMethod('hostel', method), method);
  for (const method of ['CREDIT', 'MEAL_CARD', 'STAFF_MEAL', 'bank', 'ALL'])
    assert.equal(parsePaymentHistoryMethod('hostel', method), undefined);
});

test('ALL expense splits equally with the rounding remainder on the first row', () => {
  assert.deepEqual(splitExpenseAmount(30000, 2), [15000, 15000]);
  assert.deepEqual(splitExpenseAmount(100, 3), [33.34, 33.33, 33.33]);
  assert.deepEqual(splitExpenseAmount(0.05, 4), [0.02, 0.01, 0.01, 0.01]);
  assert.deepEqual(splitExpenseAmount(1000.01, 4), [250.01, 250, 250, 250]);
  for (const [amount, parts] of [[100, 3], [999999.99, 4], [0.01, 2], [12345.67, 7]] as const) {
    const shares = splitExpenseAmount(amount, parts);
    assert.equal(shares.length, parts);
    assert.equal(Math.round(shares.reduce((sum, share) => sum + share * 100, 0)), Math.round(amount * 100));
    assert.ok(shares.every(share => Math.round(share * 100) === share * 100 || Math.abs(share * 100 - Math.round(share * 100)) < 1e-6));
  }
  assert.throws(() => splitExpenseAmount(100, 0));
});

test('ALL expense targets exclude legacy RESTAURANT and GENERAL', () => {
  assert.deepEqual(sharedExpenseTargets(['RESTAURANT_A', 'RESTAURANT_B']), ['RESTAURANT_A', 'RESTAURANT_B']);
  assert.deepEqual(sharedExpenseTargets(['HOSTEL', 'RESTAURANT_A', 'RESTAURANT_B', 'GROCERY', 'GENERAL', 'RESTAURANT']), ['HOSTEL', 'RESTAURANT_A', 'RESTAURANT_B', 'GROCERY']);
  assert.deepEqual(sharedExpenseTargets(['GROCERY']), ['GROCERY']);
});
