const mongoose = require('mongoose');

const CROP_OFFER_STATUSES = ['pending', 'accepted', 'rejected', 'withdrawn', 'expired'];

const roundSchema = new mongoose.Schema({
  by: { type: String, enum: ['buyer', 'seller'], required: true },
  quantity: { type: Number, required: true, min: 1 },
  price: { type: Number, required: true, min: 1 },
  message: { type: String, default: '', maxlength: 500 },
  at: { type: Date, default: Date.now },
}, { _id: false });

// A buyer's price offer on a listing. `quantity` and `price` always hold the
// latest round; `turn` is the side that has to answer it. (The `Offer` model is
// the unrelated promotional banner.)
const cropOfferSchema = new mongoose.Schema({
  crop: { type: mongoose.Schema.Types.ObjectId, ref: 'Crop', required: true },
  cropName: { type: String, required: true },
  cropImage: { type: String, default: '' },
  unit: { type: String, default: 'kg' },
  listingPrice: { type: Number, default: 0 },
  buyer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  buyerName: { type: String, default: '' },
  seller: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  sellerName: { type: String, default: '' },
  quantity: { type: Number, required: true, min: 1 },
  price: { type: Number, required: true, min: 1 },
  turn: { type: String, enum: ['buyer', 'seller'], default: 'seller' },
  status: { type: String, enum: CROP_OFFER_STATUSES, default: 'pending' },
  rounds: { type: [roundSchema], default: [] },
  expiresAt: { type: Date, required: true },
  respondedAt: { type: Date, default: null },
  conversation: { type: mongoose.Schema.Types.ObjectId, ref: 'Conversation', default: null },
  order: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', default: null },
}, { timestamps: true });

cropOfferSchema.index({ seller: 1, status: 1, createdAt: -1 });
cropOfferSchema.index({ buyer: 1, status: 1, createdAt: -1 });
cropOfferSchema.index({ conversation: 1, createdAt: -1 });
// One live negotiation per buyer and listing, even if the button is tapped twice.
cropOfferSchema.index(
  { crop: 1, buyer: 1 },
  { unique: true, partialFilterExpression: { status: 'pending' } }
);

module.exports = mongoose.model('CropOffer', cropOfferSchema);
module.exports.CROP_OFFER_STATUSES = CROP_OFFER_STATUSES;
