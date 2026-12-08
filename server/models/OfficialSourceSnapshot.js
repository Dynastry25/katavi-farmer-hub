const mongoose = require('mongoose');

/**
 * Last successfully downloaded and parsed official bulletin.
 *
 * Keeping the parsed payload in MongoDB means the API can serve figures even
 * when kilimo.go.tz is slow or unreachable, and every response can name the
 * exact document and week it came from.
 */
const officialSourceSnapshotSchema = new mongoose.Schema({
  key: { type: String, default: 'bulletin', unique: true },
  source: { type: String, default: 'kilimo.go.tz' },
  documentUrl: { type: String, default: '' },
  documentTitle: { type: String, default: '' },
  period: { type: String, default: '' },
  periodStart: { type: Date },
  periodEnd: { type: Date },
  fetchedAt: { type: Date, default: Date.now },
  pageCount: { type: Number, default: 0 },
  textLength: { type: Number, default: 0 },
  rowCount: { type: Number, default: 0 },
  payload: { type: mongoose.Schema.Types.Mixed, default: {} },
  lastError: { type: String, default: '' },
  lastAttemptAt: { type: Date },
}, { timestamps: true });

module.exports = mongoose.model('OfficialSourceSnapshot', officialSourceSnapshotSchema);
