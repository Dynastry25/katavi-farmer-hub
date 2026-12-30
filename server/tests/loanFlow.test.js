const { test } = require('node:test');
const assert = require('node:assert');

const {
  parseMoney,
  applyDisbursement,
  applyRepayment,
} = require('../services/loan.service');

const approved = () => ({
  _id: 'loan-1',
  loanName: 'Mkopo wa mbegu',
  amount: '500,000',
  status: 'approved',
  agreementSignedAt: new Date('2026-01-01'),
  repaymentStatus: 'none',
  remaining: '',
  repayments: [],
});

test('parseMoney reads comma formatted loan amounts', () => {
  assert.strictEqual(parseMoney('500,000'), 500000);
  assert.strictEqual(parseMoney(1200.5), 1200.5);
  assert.ok(Number.isNaN(parseMoney('')));
});

test('disbursement needs a signed agreement and happens once', () => {
  const noAgreement = { ...approved(), agreementSignedAt: null };
  assert.match(applyDisbursement(noAgreement).error, /mkataba/);

  const pending = { ...approved(), status: 'pending' };
  assert.ok(applyDisbursement(pending).error);

  const loan = approved();
  const result = applyDisbursement(loan, { method: 'mobile_money', reference: 'REF-1' });
  assert.strictEqual(result.application.disbursedAmount, '500000');
  assert.strictEqual(result.application.remaining, '500000');
  assert.strictEqual(result.application.disbursementReference, 'REF-1');
  assert.ok(result.application.disbursedAt instanceof Date);

  assert.ok(applyDisbursement(loan).error);
});

test('repayments reduce the balance and complete the loan', () => {
  const loan = approved();
  applyDisbursement(loan);

  assert.ok(applyRepayment(loan, { amount: 100000 }).error === undefined);
  assert.strictEqual(loan.remaining, '400000');
  assert.strictEqual(loan.repaymentStatus, 'partial');

  const over = applyRepayment(loan, { amount: 999999 });
  assert.match(over.error, /salio/);

  applyRepayment(loan, { amount: 400000, method: 'mobile_money' });
  assert.strictEqual(loan.remaining, '0');
  assert.strictEqual(loan.repaymentStatus, 'paid');
  assert.strictEqual(loan.status, 'completed');
  assert.strictEqual(loan.repayments.length, 2);
  assert.ok(applyRepayment(loan, { amount: 1 }).error);
});

test('repayment is refused before disbursement', () => {
  const loan = approved();
  assert.ok(applyRepayment(loan, { amount: 1000 }).error);
});
