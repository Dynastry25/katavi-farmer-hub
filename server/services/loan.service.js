// Loan disbursement and repayment rules. Amounts stay as strings on the model
// (legacy clients print them as-is), so the maths parses them first.

const parseMoney = (value) => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  const cleaned = String(value ?? '').replace(/[^0-9.]/g, '');
  if (!cleaned) return NaN;
  const numeric = Number(cleaned);
  return Number.isFinite(numeric) ? numeric : NaN;
};

const formatMoney = (value) => String(Math.round((Number(value) || 0) * 100) / 100);

const sumRepaid = (repayments = []) => repayments.reduce((total, row) => {
  const value = parseMoney(row?.amount);
  return total + (Number.isFinite(value) ? value : 0);
}, 0);

const applyDisbursement = (application, { method = '', reference = '', date = new Date() } = {}) => {
  if (!application) return { error: 'Ombi hili halipatikani' };
  if (application.status !== 'approved') {
    return { error: 'Ombi hili haliko kwenye hali ya kuidhinishwa' };
  }
  if (application.disbursedAt) return { error: 'Mkopo huu umetolewa tayari' };
  if (!application.agreementSignedAt) {
    return { error: 'Sajili mkataba wa mkopo kwanza kabla ya kutoa fedha' };
  }

  const amount = parseMoney(application.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    return { error: 'Kiasi cha mkopo si sahihi' };
  }

  application.disbursedAt = date;
  application.disbursedAmount = formatMoney(amount);
  application.disbursementMethod = String(method || '').trim().slice(0, 40) || 'mobile_money';
  application.disbursementReference = String(reference || '').trim().slice(0, 80)
    || `DISB-${application._id || date.getTime()}`;
  if (!application.remaining) application.remaining = formatMoney(amount);
  if (!application.nextPayment) {
    const due = new Date(date);
    due.setMonth(due.getMonth() + 1);
    application.nextPayment = due.toISOString().split('T')[0];
  }
  if (application.repaymentStatus === 'none' || application.repaymentStatus === 'paid') {
    application.repaymentStatus = 'partial';
  }
  return { application };
};

const applyRepayment = (application, { amount, method = '', note = '', date = new Date() } = {}) => {
  if (!application) return { error: 'Ombi hili halipatikani' };
  if (!application.disbursedAt) return { error: 'Mkopo huu bado haujatolewa' };
  if (application.status === 'completed' || application.repaymentStatus === 'paid') {
    return { error: 'Mkopo huu umelipwa tayari' };
  }

  const payment = parseMoney(amount);
  if (!Number.isFinite(payment) || payment <= 0) {
    return { error: 'Weka kiasi sahihi cha malipo' };
  }

  const total = parseMoney(application.amount);
  const current = parseMoney(application.remaining);
  const remainingBefore = application.remaining !== '' && Number.isFinite(current)
    ? current
    : Math.max((Number.isFinite(total) ? total : 0) - sumRepaid(application.repayments), 0);
  if (remainingBefore <= 0) return { error: 'Mkopo huu umelipwa tayari' };
  if (payment > remainingBefore + 0.001) {
    return { error: `Kiasi kinazidi salio (${formatMoney(remainingBefore)})` };
  }

  const remainingAfter = Math.max(0, Math.round((remainingBefore - payment) * 100) / 100);
  application.repayments = [
    ...(application.repayments || []),
    {
      amount: formatMoney(payment),
      date: date.toISOString().split('T')[0],
      method: String(method || '').trim().slice(0, 40) || 'cash',
      note: String(note || '').trim().slice(0, 200),
    },
  ];
  application.remaining = formatMoney(remainingAfter);
  application.repaymentStatus = remainingAfter <= 0 ? 'paid' : 'partial';
  if (remainingAfter <= 0) application.status = 'completed';
  else if (application.status === 'completed') application.status = 'approved';
  return { application, remaining: remainingAfter };
};

module.exports = {
  parseMoney,
  formatMoney,
  sumRepaid,
  applyDisbursement,
  applyRepayment,
};
