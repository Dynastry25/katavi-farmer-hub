const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const userSchema = new mongoose.Schema({
  name: { type: String, required: [true, 'Jina kamili linahitajika'], trim: true },
  email: { type: String, required: [true, 'Barua pepe inahitajika'], unique: true, lowercase: true, trim: true },
  phone: { type: String, required: [true, 'Namba ya simu inahitajika'], trim: true },
  password: { type: String, required: [true, 'Nenosiri linahitajika'], minlength: 6 },
  role: { type: String, enum: ['farmer', 'buyer', 'seller', 'expert', 'logistics', 'warehouse', 'admin', 'support', 'content_moderator', 'finance_officer', 'lender'], default: 'farmer' },
  isActive: { type: Boolean, default: true },
  isVerified: { type: Boolean, default: false },
  // Business roles cleared through the KYC review workflow.
  verifiedRoles: [{ type: String }],
  profilePicture: { type: String, default: '' },
  location: { type: String, default: '' },
  district: { type: String, default: '' },
  ward: { type: String, default: '' },
  village: { type: String, default: '' },
  bio: { type: String, default: '' },
  // Worker profile: trades the user offers and when they are free to work.
  skills: [{ type: String, trim: true, maxlength: 30 }],
  availability: { type: String, default: '', maxlength: 200 },
  idNumber: { type: String, default: '' },
  dateOfBirth: { type: String, default: '' },
  rating: { type: Number, default: 5.0 },
  creditScore: { type: Number, default: 50, min: 0, max: 100 },
  creditScoreUpdatedAt: { type: Date, default: null },
  trustScore: { type: Number, default: 60, min: 0, max: 100 },
  trustScoreUpdatedAt: { type: Date, default: null },
  twoFactorEnabled: { type: Boolean, default: false },
  twoFactorCodeHash: { type: String, default: '' },
  twoFactorCodeExpires: { type: Date, default: null },
  phoneVerified: { type: Boolean, default: false },
  phoneOtpHash: { type: String, default: '' },
  phoneOtpExpires: { type: Date, default: null },
  lastSeen: { type: Date, default: null },
  farmSize: { type: String, default: '' },
  farmLocation: { type: String, default: '' },
  crops: [{ type: String }],
  businessType: { type: String, default: '' },
  businessLocation: { type: String, default: '' },
  expertise: { type: String, default: '' },
  experience: { type: String, default: '' },
  // Attribution for the agent network: set once at registration.
  referredBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
}, { timestamps: true });

userSchema.index({ role: 1, createdAt: -1 });
userSchema.index({ createdAt: -1 });
userSchema.index({ phone: 1 });
userSchema.index({ referredBy: 1 });

userSchema.pre('save', async function() {
  if (!this.isModified('password')) return;
  const salt = await bcrypt.genSalt(10);
  this.password = await bcrypt.hash(this.password, salt);
});

userSchema.methods.comparePassword = async function(candidatePassword) {
  return bcrypt.compare(candidatePassword, this.password);
};

module.exports = mongoose.model('User', userSchema);
