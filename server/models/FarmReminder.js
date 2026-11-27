const mongoose = require('mongoose');

const REMINDER_TYPES = ['irrigation', 'fertilizer', 'pest', 'harvest', 'other'];

const farmReminderSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  farm: { type: mongoose.Schema.Types.ObjectId, ref: 'Farm', default: null },
  title: { type: String, required: true, trim: true, maxlength: 120 },
  type: { type: String, enum: REMINDER_TYPES, default: 'other' },
  dueDate: { type: Date, required: true },
  note: { type: String, default: '', maxlength: 500 },
  done: { type: Boolean, default: false },
  completedAt: { type: Date, default: null },
}, { timestamps: true });

farmReminderSchema.index({ user: 1, dueDate: 1 });
farmReminderSchema.index({ farm: 1, dueDate: 1 });

module.exports = mongoose.model('FarmReminder', farmReminderSchema);
module.exports.REMINDER_TYPES = REMINDER_TYPES;
