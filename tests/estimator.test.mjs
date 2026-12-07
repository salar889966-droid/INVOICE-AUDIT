import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateSavings } from '../estimator.mjs';

test('estimator: £1,000,000 at 2% = £20,000', () => {
  assert.equal(estimateSavings(1000000, 2).candidateAmountGBP, 20000);
});
test('estimator: £250,000 at 1% = £2,500; £3,000,000 at 5% = £150,000', () => {
  assert.equal(estimateSavings(250000, 1).candidateAmountGBP, 2500);
  assert.equal(estimateSavings(3000000, 5).candidateAmountGBP, 150000);
});
test('estimator: rejects negative spend and rate over 100', () => {
  assert.throws(() => estimateSavings(-1, 2));
  assert.throws(() => estimateSavings(1000, 101));
});
