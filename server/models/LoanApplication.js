const mongoose = require('mongoose');

const loanApplicationSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  loan: { type: mongoose.Schema.Types.ObjectId, ref: 'Loan' },
  loanName: { type: String, required: true },
  amount: { type: String, required: true },
  loanPurpose: { type: String, default: '' },
  repaymentPlan: { type: String, default: '' },
  date: { type: String, default: () => new Date().toISOString().split('T')[0] },
  status: { type: String, enum: ['pending', 'info_requested', 'approved', 'rejected', 'completed'], default: 'pending' },
  infoRequestNote: { type: String, default: '' },
  reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  reviewedAt: { type: Date, default: null },
  agreementSignedAt: { type: Date, default: null },
  agreementReference: { type: String, default: '' },
  repaymentStatus: { type: String, enum: ['none', 'partial', 'paid', 'overdue'], default: 'none' },
  remaining: { type: String, default: '' },
  nextPayment: { type: String, default: '' },
  disbursedAt: { type: Date, default: null },
  disbursedAmount: { type: String, default: '' },
  disbursementMethod: { type: String, default: '' },
  disbursementReference: { type: String, default: '' },
  repayments: [{
    amount: { type: String, default: '' },
    date: { type: String, default: '' },
    method: { type: String, default: '' },
    note: { type: String, default: '' },
  }],
}, { timestamps: true });

loanApplicationSchema.index({ user: 1, createdAt: -1 });
loanApplicationSchema.index({ status: 1, createdAt: -1 });

module.exports = mongoose.model('LoanApplication', loanApplicationSchema);
