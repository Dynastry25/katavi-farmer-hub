const mongoose = require('mongoose');

const SAVED_KINDS = ['crop', 'input', 'buyer', 'service', 'job', 'training'];

// A bookmark saved from anywhere in the app. Crop favourites keep using the
// legacy Favorite collection (and are merged in the saved listing).
const savedItemSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  kind: { type: String, enum: SAVED_KINDS, required: true },
  itemId: { type: mongoose.Schema.Types.ObjectId, required: true },
  // Price when the user saved it; compared with the live price for drops.
  savedPrice: { type: Number, default: 0 },
  savedAt: { type: Date, default: Date.now },
}, { timestamps: true });

savedItemSchema.index({ user: 1, kind: 1, itemId: 1 }, { unique: true });
savedItemSchema.index({ user: 1, savedAt: -1 });

const SavedItem = mongoose.model('SavedItem', savedItemSchema);

module.exports = SavedItem;
module.exports.SAVED_KINDS = SAVED_KINDS;
