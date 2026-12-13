import test from 'node:test';
import assert from 'node:assert/strict';
import { validatePlan, addInterval, renewalInvoiceDue } from '../billing.mjs';

test('validatePlan accepts a plan and converts the price without float drift', () => {
  const v = validatePlan({ code: 'Starter-Monthly', name: ' Starter ', price: '1,499.90', currency: 'gbp', interval: 'month', trialDays: '14', description: 'x' });
  assert.deepEqual(v, { code: 'starter-monthly', name: 'Starter', description: 'x', amountMinor: 149990, currency: 'GBP', interval: 'month', trialDays: 14 });
  assert.equal(validatePlan({ code: 'ab', name: 'AB', price: '0.10', currency: 'EUR', interval: 'year' }).amountMinor, 10);
});
test('validatePlan rejects bad input with a field name', () => {
  const bad = (patch, field) => assert.throws(() => validatePlan({ code: 'ok-plan', name: 'Plan', price: '10', currency: 'GBP', interval: 'month', ...patch }), e => e.status === 422 && e.field === field);
  bad({ code: 'Bad Code!' }, 'code'); bad({ name: 'x' }, 'name'); bad({ price: '0' }, 'price'); bad({ price: '10.999' }, 'price');
  bad({ price: 'abc' }, 'price'); bad({ currency: 'JPY' }, 'currency'); bad({ interval: 'week' }, 'interval'); bad({ trialDays: 91 }, 'trialDays'); bad({ trialDays: 1.5 }, 'trialDays');
});
test('addInterval clamps to the end of shorter months and handles years', () => {
  assert.equal(addInterval('2026-01-31', 'month'), '2026-02-28');
  assert.equal(addInterval('2028-01-31', 'month'), '2028-02-29');
  assert.equal(addInterval('2026-12-12', 'month'), '2027-01-12');
  assert.equal(addInterval('2028-02-29', 'year'), '2029-02-28');
  assert.equal(addInterval('2026-03-15', 'month', 12), '2027-03-15');
});
test('renewalInvoiceDue only for live, non-cancelling subscriptions inside the notice window', () => {
  const sub = { status: 'active', cancelRequestedAt: null, currentPeriodEnd: '2027-01-10' };
  assert.equal(renewalInvoiceDue(sub, '2026-12-12'), false);
  assert.equal(renewalInvoiceDue(sub, '2026-12-27'), true);
  assert.equal(renewalInvoiceDue({ ...sub, cancelRequestedAt: '2026-12-01' }, '2026-12-27'), false);
  assert.equal(renewalInvoiceDue({ ...sub, status: 'incomplete' }, '2026-12-27'), false);
  assert.equal(renewalInvoiceDue({ ...sub, status: 'trialing' }, '2026-12-27'), true);
});
