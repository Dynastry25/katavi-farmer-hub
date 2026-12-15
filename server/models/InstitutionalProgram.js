const mongoose = require('mongoose');

const PROGRAM_STATUSES = ['planned', 'active', 'completed', 'paused'];

const institutionalProgramSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 160 },
  description: { type: String, default: '', maxlength: 1000 },
  targetAreas: { type: [String], default: [] },
  goals: { type: String, default: '', maxlength: 1000 },
  beneficiaries: { type: Number, default: 0, min: 0 },
  startDate: { type: Date, default: null },
  endDate: { type: Date, default: null },
  status: { type: String, enum: PROGRAM_STATUSES, default: 'planned' },
  progress: { type: Number, default: 0, min: 0, max: 100 },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
}, { timestamps: true });

institutionalProgramSchema.index({ status: 1, startDate: -1 });

module.exports = mongoose.model('InstitutionalProgram', institutionalProgramSchema);
module.exports.PROGRAM_STATUSES = PROGRAM_STATUSES;
