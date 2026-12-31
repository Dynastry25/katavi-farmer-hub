const mongoose = require('mongoose');

const WEEK_DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const VERIFICATION_STATES = ['unverified', 'pending', 'verified'];

// Work-specific half of a person's profile. Name, bio, skills list and
// availability note stay on `User`, which other modules already read.
const workerProfileSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
  available: { type: Boolean, default: true },
  days: { type: [{ type: String, enum: WEEK_DAYS }], default: [] },
  skillYears: {
    type: [new mongoose.Schema({
      name: { type: String, required: true, trim: true, maxlength: 30 },
      years: { type: Number, default: 0, min: 0, max: 60 },
    }, { _id: false })],
    default: [],
  },
  // Work done outside the platform, as stated by the worker.
  history: {
    type: [new mongoose.Schema({
      title: { type: String, required: true, trim: true, maxlength: 120 },
      employer: { type: String, default: '', trim: true, maxlength: 120 },
      period: { type: String, default: '', trim: true, maxlength: 60 },
    }, { _id: false })],
    default: [],
  },
  referees: {
    type: [new mongoose.Schema({
      name: { type: String, required: true, trim: true, maxlength: 80 },
      relation: { type: String, default: '', trim: true, maxlength: 80 },
      phone: { type: String, default: '', trim: true, maxlength: 20 },
      status: { type: String, enum: VERIFICATION_STATES, default: 'unverified' },
    }, { _id: false })],
    default: [],
  },
  certificates: {
    type: [new mongoose.Schema({
      name: { type: String, required: true, trim: true, maxlength: 120 },
      url: { type: String, default: '', maxlength: 500 },
      status: { type: String, enum: VERIFICATION_STATES, default: 'unverified' },
    }, { _id: false })],
    default: [],
  },
}, { timestamps: true });

module.exports = mongoose.model('WorkerProfile', workerProfileSchema);
module.exports.WEEK_DAYS = WEEK_DAYS;
