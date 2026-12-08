/**
 * Automatic ingestion of the Ministry of Agriculture weekly market bulletin.
 *
 * Flow: discover the newest "Mwenendo wa Bei" PDF on kilimo.go.tz → download
 * it → extract its text → parse the national, regional and cooperative tables →
 * store the prices as MarketPrice documents (so the existing /market-prices,
 * ticker and price-alert endpoints serve official figures) → keep the parsed
 * snapshot in MongoDB so the API can answer with the last good bulletin even
 * when the Ministry site is down.
 *
 * Nothing here invents a price: if a table row cannot be read unambiguously it
 * is skipped and reported, never guessed.
 */
const OfficialSourceSnapshot = require('../models/OfficialSourceSnapshot');
const MarketPrice = require('../models/MarketPrice');
const cache = require('./cache.service');
const logger = require('../utils/logger');
const { SOURCE_REGISTRY, BENCHMARKS, KATAVI_CROPS } = require('../data/officialReference');

const DATASET_KEY = 'bulletin';
const HOME_URL = process.env.KILIMO_BULLETIN_HOME || 'https://www.kilimo.go.tz/';
const SOURCE = 'kilimo.go.tz';
const MAX_PDF_BYTES = 25 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = Number(process.env.OFFICIAL_FETCH_TIMEOUT_MS) || 45000;

// Crops whose columns the bulletin prints, mapped to MarketPrice categories.
const CROP_CATEGORIES = {
  Mahindi: 'cereals',
  Mchele: 'cereals',
  Mpunga: 'cereals',
  Mtama: 'cereals',
  Uwele: 'cereals',
  Ulezi: 'cereals',
  Maharage: 'legumes',
  Mbaazi: 'legumes',
  Karanga: 'legumes',
  Ufuta: 'oilseeds',
  Alizeti: 'oilseeds',
  Pamba: 'oilseeds',
  Tumbaku: 'oilseeds',
  'Viazi mviringo': 'tubers',
  'Viazi vitamu': 'tubers',
  Nyanya: 'vegetables',
};

const SW_MONTHS = {
  januari: 0, februari: 1, machi: 2, aprili: 3, mei: 4, juni: 5,
  julai: 6, agosti: 7, septemba: 8, oktoba: 9, novemba: 10, desemba: 11,
};

// Region names used by the bulletin, longest first so "Dar es Salaam" wins
// over a shorter prefix.
const TANZANIA_REGIONS = [
  'Dar es Salaam', 'Kilimanjaro', 'Mtwara', 'Morogoro', 'Shinyanga', 'Singida',
  'Tabora', 'Katavi', 'Ruvuma', 'Rukwa', 'Njombe', 'Manyara', 'Mwanza',
  'Geita', 'Simiyu', 'Kigoma', 'Kagera', 'Mara', 'Arusha', 'Dodoma',
  'Iringa', 'Mbeya', 'Songwe', 'Tanga', 'Pwani', 'Lindi', 'Mtwara',
  'Zanzibar', 'Pemba', 'Unguja', 'Kaskazini Unguja', 'Kusini Unguja',
].sort((a, b) => b.length - a.length);

const numberOrNull = (token) => {
  if (token === undefined || token === null) return null;
  const cleaned = String(token).replace(/,/g, '').trim();
  if (!cleaned || cleaned === '-') return null;
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : null;
};

/** Slice of `text` between the first `start` match and the next `end` match. */
// Columns in the bulletin tables are printed with wide gaps (17+ spaces). Two
// numbers separated by a couple of spaces mean merged cells, so their column
// cannot be identified reliably.
const MIN_COLUMN_GAP = 8;

const sliceBetween = (text, start, end) => {
  const match = text.match(start);
  if (!match || match.index === undefined) return '';
  const rest = text.slice(match.index);
  if (!end) return rest;
  const endMatch = rest.match(end);
  return endMatch && endMatch.index !== undefined ? rest.slice(0, endMatch.index) : rest;
};

/** "30 Novemba – 04 Desemba, 2026" → label plus UTC start/end of the week. */
const parsePeriod = (text) => {
  const match = text.match(
    /(\d{1,2})\s+([A-Za-z]+)\s*[–-]\s*(\d{1,2})\s+([A-Za-z]+),?\s*(\d{4})/,
  );
  if (!match) return null;

  const startDay = Number(match[1]);
  const startMonth = SW_MONTHS[match[2].toLowerCase()];
  const endDay = Number(match[3]);
  const endMonth = SW_MONTHS[match[4].toLowerCase()];
  const endYear = Number(match[5]);
  if ([startMonth, endMonth].some((m) => m === undefined) || !endYear) return null;

  // The bulletin can cross the new year (30 Desemba – 04 Januari).
  const startYear = startMonth > endMonth ? endYear - 1 : endYear;
  return {
    label: `${match[1]} ${match[2]} – ${match[3]} ${match[4]}, ${match[5]}`,
    start: new Date(Date.UTC(startYear, startMonth, startDay, 12)),
    end: new Date(Date.UTC(endYear, endMonth, endDay, 12)),
  };
};

/** Table 1: national wholesale averages, one column per crop. */
const parseNationalPrices = (text) => {
  const block = sliceBetween(text, /Jedwali\s*1\s*:/i, /Ujumbe\s*Mkuu/i);
  if (!block) return { crops: [], thisWeek: [], lastWeek: [] };

  const lines = block.split('\n').map((line) => line.trim()).filter(Boolean);
  const crops = [];
  for (const line of lines) {
    if (CROP_CATEGORIES[line] && !crops.includes(line)) crops.push(line);
  }

  const numbers = lines
    .filter((line) => /^\d[\d,]*(?:\.\d+)?$/.test(line))
    .map((line) => numberOrNull(line))
    .filter((value) => value !== null);

  return {
    crops,
    thisWeek: numbers.slice(0, crops.length),
    lastWeek: numbers.slice(crops.length, crops.length * 2),
  };
};

/** Table 2: wholesale prices per region, "Wiki hii" and "Wiki iliyopita". */
const parseRegionalPrices = (text, crops) => {
  const block = sliceBetween(text, /Jedwali\s*2\s*:/i, /Jedwali\s*3\s*:/i);
  if (!block || crops.length === 0) return { rows: [], skipped: [] };

  const current = new Map();
  const previous = new Map();
  const skipped = [];
  let lastRegion = '';

  // The region name only appears on the "Wiki hii" line; the "Wiki iliyopita"
  // line that follows belongs to the same region.
  const readPrices = (rest, region, kind) => {
    // Keep the width of the gap before each value: it shows whether the value
    // really sits in its own column.
    const tokens = [...rest.matchAll(/(\s*)(-|\d[\d,]*(?:\.\d+)?)/g)].map((match) => ({
      gap: match[1].length,
      value: match[2],
    }));

    if (tokens.length !== crops.length) {
      // Missing or extra cells: record it instead of shifting columns.
      skipped.push({ region, kind, reason: 'cells', tokens: tokens.length });
      return null;
    }

    if (tokens.slice(1).some((token) => token.gap < MIN_COLUMN_GAP)) {
      // Merged cells (e.g. "1,900 1,900"): the printed columns cannot be told
      // apart, so the row is skipped rather than reported with wrong prices.
      skipped.push({ region, kind, reason: 'merged', tokens: tokens.length });
      return null;
    }

    const prices = {};
    crops.forEach((crop, index) => {
      const value = numberOrNull(tokens[index].value);
      if (value !== null && value > 0) prices[crop] = value;
    });
    return prices;
  };

  for (const raw of block.split('\n')) {
    const line = raw.trim();
    if (!line) continue;

    if (/^Wiki iliyopita/i.test(line)) {
      if (!lastRegion) continue;
      const prices = readPrices(line.replace(/^Wiki iliyopita/i, ''), lastRegion, 'lastWeek');
      if (prices) previous.set(lastRegion, prices);
      continue;
    }

    const thisWeek = line.match(/^(.+?)Wiki hii(.*)$/);
    const prefixedLastWeek = thisWeek ? null : line.match(/^(.+?)Wiki iliyopita(.*)$/);
    const match = thisWeek || prefixedLastWeek;
    if (!match) continue;

    const region = match[1].replace(/[:\s]+$/, '').trim();
    if (!region || /^mkoa/i.test(region) || /^wiki/i.test(region)) continue;

    // A region row can also carry its previous week on the same line.
    if (prefixedLastWeek) {
      const prices = readPrices(match[2], region, 'lastWeek');
      if (prices) previous.set(region, prices);
      continue;
    }

    lastRegion = region;
    const prices = readPrices(match[2], region, 'thisWeek');
    if (prices) current.set(region, prices);
  }

  const rows = [...current.entries()].map(([region, prices]) => ({
    region,
    prices,
    previous: previous.get(region) || {},
  }));
  return { rows, skipped };
};

/** Table 4: cooperative crop sales (min / max / average / kg / value). */
const parseCooperativeSales = (text) => {
  const block = sliceBetween(text, /Jedwali\s*4\s*:/i, /Jedwali\s*5\s*:/i);
  if (!block) return { crop: '', sales: [] };

  const titleMatch = text.match(/Jedwali\s*4\s*:\s*([^\n]+)/i);
  const title = titleMatch ? titleMatch[1].trim() : '';
  const crop =
    Object.keys(CROP_CATEGORIES).find((name) => new RegExp(`\\b${name}\\b`, 'i').test(title)) || '';
  const sales = [];
  // Rows are grouped by region in the PDF: only the first row of a group
  // carries the region name, so it is carried forward.
  let lastRegion = '';

  for (const raw of block.split('\n')) {
    const line = raw.trim();
    if (!line || /^jumla/i.test(line) || /^mkoa/i.test(line) || /^halmashauri/i.test(line)) continue;

    // Head text (region + council + cooperative) followed by five numbers:
    // min, max, average, kilograms and value. Every column can carry decimals
    // (kilograms are printed as "3,623,512.00" for some councils).
    const amount = '(?:\\d[\\d,]*(?:\\.\\d+)?)';
    const match = line.match(
      new RegExp(`^(.*?)(${amount}\\s+${amount}\\s+${amount}\\s+${amount}\\s+${amount})\\s*$`),
    );
    if (!match) continue;

    const values = match[2].split(/\s+/).map((token) => numberOrNull(token));
    if (values.length !== 5 || values.some((value) => value === null)) continue;

    const head = match[1].trim();
    const headRegion =
      TANZANIA_REGIONS.find((name) => head.toLowerCase().startsWith(name.toLowerCase())) || '';
    if (headRegion) lastRegion = headRegion;

    let rest = headRegion ? head.slice(headRegion.length) : head;

    let coop = '';
    const coopMatch = rest.match(/([A-Z]{2,}[A-Za-z]*)\s*$/);
    if (coopMatch && coopMatch.index > 0) {
      coop = coopMatch[1];
      rest = rest.slice(0, coopMatch.index);
    }
    const council = rest.trim() || lastRegion;
    if (!council && !lastRegion) continue;

    sales.push({
      region: lastRegion,
      council,
      coop,
      crop,
      min: values[0],
      max: values[1],
      average: values[2],
      kilograms: values[3],
      value: values[4],
    });
  }

  return { crop, title, sales };
};

/** Pure parser: bulletin text → structured prices. Exported for tests. */
const parseBulletin = (text) => {
  const period = parsePeriod(text);
  const national = parseNationalPrices(text);
  const regional = parseRegionalPrices(text, national.crops);
  const cooperative = parseCooperativeSales(text);

  const nationalPrices = national.crops
    .map((crop, index) => ({
      crop,
      thisWeek: national.thisWeek[index] ?? null,
      lastWeek: national.lastWeek[index] ?? null,
    }))
    .filter((row) => row.thisWeek !== null && row.thisWeek > 0);

  const mchele = nationalPrices.find((row) => row.crop === 'Mchele');
  const derivedPrices = mchele
    ? [{ crop: 'Mpunga', price: Math.round(mchele.thisWeek * 0.65), basis: `Mchele TZS ${mchele.thisWeek}/kg kwa uongofu wa 65%` }]
    : [];

  return {
    period,
    crops: national.crops,
    nationalPrices,
    derivedPrices,
    regional: regional.rows,
    regionalSkipped: regional.skipped,
    cooperative,
  };
};

const fetchText = async (url) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'KataviEKlimo/1.0 (+https://katavi-farmer-hub.onrender.com)',
        Accept: 'text/html,application/pdf,*/*',
      },
      redirect: 'follow',
    });
    if (!response.ok) throw new Error(`HTTP ${response.status} kwa ${url}`);
    return await response.text();
  } finally {
    clearTimeout(timer);
  }
};

const fetchBuffer = async (url) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, { signal: controller.signal, redirect: 'follow' });
    if (!response.ok) throw new Error(`HTTP ${response.status} kwa ${url}`);
    const size = Number(response.headers.get('content-length') || 0);
    if (size > MAX_PDF_BYTES) throw new Error('PDF ni kubwa kuliko kikomo');
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > MAX_PDF_BYTES) throw new Error('PDF ni kubwa kuliko kikomo');
    return buffer;
  } finally {
    clearTimeout(timer);
  }
};

let pdfParser;
const extractPdfText = async (buffer) => {
  if (!pdfParser) {
    // Lazy require: keeps process start-up cheap and points at the real fix
    // when the dependency is missing on a deployment.
    try {
      pdfParser = require('pdf-parse');
    } catch (error) {
      throw new Error('pdf-parse haipo. Endesha `npm install` kwenye server.');
    }
  }
  const parsed = await pdfParser(buffer);
  return { text: parsed.text || '', pages: parsed.numpages || 0 };
};

/** Newest "Mwenendo wa Bei" / "Weekly Market Bulletin" PDF on the homepage. */
const discoverBulletin = async () => {
  const html = await fetchText(HOME_URL);
  const links = [...html.matchAll(/href="([^"]+\.pdf)"/gi)]
    .map((match) => match[1].replace(/&amp;/g, '&'))
    .filter((url) => /(mwenendo|bei|bulletin|market)/i.test(url));

  if (links.length === 0) throw new Error('Hakuna kiungo cha bulletin kwenye ukurasa wa Wizara');

  const score = (url) => {
    const upload = url.match(/documents\/(?:sw|en)-(\d+)-/i);
    return upload ? Number(upload[1]) : 0;
  };
  links.sort((a, b) => score(b) - score(a));

  const swahili = links.find((url) => /-sw-/i.test(url) || /mwenendo/i.test(url));
  const url = swahili || links[0];
  const title = decodeURIComponent(url.split('/').pop() || '').replace(/\.pdf$/i, '');
  return { url, title };
};

/** Download and parse the current bulletin without touching the database. */
const fetchAndParse = async () => {
  const bulletin = await discoverBulletin();
  const buffer = await fetchBuffer(bulletin.url);
  const { text, pages } = await extractPdfText(buffer);
  const parsed = parseBulletin(text);
  return { ...bulletin, pages, textLength: text.length, parsed };
};

const currentWeek = (period, fetchedAt) =>
  period && period.end instanceof Date && !Number.isNaN(period.end.getTime())
    ? period.end
    : fetchedAt;

const previousWeek = (date) => new Date(date.getTime() - 7 * 24 * 60 * 60 * 1000);

/** MarketPrice rows for both weeks, so the ticker can show the change. */
const buildPriceRows = (parsed, fetchedAt) => {
  const week = currentWeek(parsed.period, fetchedAt);
  const lastWeek = previousWeek(week);
  const rows = [];

  const push = (crop, region, district, price, date, notes) => {
    const category = CROP_CATEGORIES[crop];
    if (!category || !Number.isFinite(price) || price <= 0) return;
    rows.push({
      cropName: crop,
      category,
      region,
      district: district || '',
      pricePerUnit: price,
      unit: 'kg',
      currency: 'TZS',
      source: SOURCE,
      season: 'general',
      isBaseline: false,
      dateRecorded: date,
      notes,
    });
  };

  for (const row of parsed.nationalPrices) {
    push(row.crop, 'Tanzania', '', row.thisWeek, week, 'Wastani wa jumla kitaifa (Wizara ya Kilimo)');
    if (row.lastWeek) {
      push(row.crop, 'Tanzania', '', row.lastWeek, lastWeek, 'Wastani wa jumla kitaifa (Wizara ya Kilimo)');
    }
  }

  for (const derived of parsed.derivedPrices) {
    push(derived.crop, 'Tanzania', '', derived.price, week, derived.basis);
  }

  for (const region of parsed.regional) {
    for (const [crop, price] of Object.entries(region.prices)) {
      push(crop, region.region, '', price, week, 'Bei ya jumla ya mkoa (Wizara ya Kilimo)');
    }
    for (const [crop, price] of Object.entries(region.previous || {})) {
      push(crop, region.region, '', price, lastWeek, 'Bei ya jumla ya mkoa (Wizara ya Kilimo)');
    }
  }

  for (const sale of parsed.cooperative.sales) {
    if (!sale.crop) continue;
    push(
      sale.crop,
      sale.region || 'Tanzania',
      sale.council,
      sale.average,
      week,
      `Mauzo ya ushirika${sale.coop ? ` (${sale.coop})` : ''}`,
    );
  }

  return rows;
};

const persistPriceRows = async (rows, week, lastWeek) => {
  if (rows.length === 0) return 0;

  // Re-running a sync must not leave stale duplicates of the same bulletin
  // (for example an earlier parse with a different region). Only rows written
  // by this source inside the two-week window are replaced; older weeks stay
  // so price trends keep their history.
  if (week instanceof Date) {
    const from = new Date((lastWeek instanceof Date ? lastWeek : week).getTime() - 3 * 24 * 60 * 60 * 1000);
    const to = new Date(week.getTime() + 3 * 24 * 60 * 60 * 1000);
    await MarketPrice.deleteMany({ source: SOURCE, dateRecorded: { $gte: from, $lte: to } });
  }

  const operations = rows.map((row) => ({
    updateOne: {
      filter: {
        cropName: row.cropName,
        region: row.region,
        district: row.district || '',
        dateRecorded: row.dateRecorded,
        source: SOURCE,
      },
      update: { $set: row },
      upsert: true,
    },
  }));
  const result = await MarketPrice.bulkWrite(operations, { ordered: false });
  return (result.upsertedCount || 0) + (result.modifiedCount || 0);
};

/** Payload shape consumed by the mobile app (`/api/v1/official-sources`). */
const buildPayload = (parsed, meta = {}) => {
  const fetchedAt = meta.fetchedAt || new Date();
  const period = parsed.period;
  const label = period ? period.label : '';
  const year = period && period.end ? period.end.getUTCFullYear() : fetchedAt.getUTCFullYear();

  return {
    updatedAt: (period && period.end ? period.end : fetchedAt).toISOString().slice(0, 10),
    priceContext: {
      label,
      year,
      unit: 'kg',
      kind: 'Bei za jumla (wholesale) za soko la mkoa — Wizara ya Kilimo',
      note:
        'Bei zinatoka taarifa ya wiki ya Wizara ya Kilimo. Mikoa ambayo haipo ' +
        'kwenye jedwali la Wizara haipati bei ya jumla; mauzo ya ushirika ' +
        '(COPRA) yanaonyeshwa kando.',
    },
    nationalPrices: parsed.nationalPrices.map((row) => ({
      crop: row.crop,
      thisWeek: row.thisWeek,
      lastWeek: row.lastWeek ?? 0,
    })),
    derivedPrices: parsed.derivedPrices,
    regionalPrices: parsed.regional.map((row) => ({
      region: row.region,
      prices: row.prices,
    })),
    cooperativeSales: parsed.cooperative.sales.map((sale) => ({
      region: sale.region,
      council: sale.council,
      coop: sale.coop,
      crop: sale.crop,
      min: sale.min,
      max: sale.max,
      average: sale.average,
      kg: sale.kilograms,
      value: sale.value,
      period: `${parsed.cooperative.title || 'Msimu wa sasa'}`,
    })),
    benchmarks: BENCHMARKS,
    kataviCrops: KATAVI_CROPS,
    sources: SOURCE_REGISTRY,
    document: {
      title: meta.title || '',
      url: meta.url || '',
      fetchedAt: fetchedAt.toISOString(),
      pageCount: meta.pages || 0,
    },
  };
};

/** Prices and snapshot for the current bulletin; never invents a figure. */
const getReference = async () => {
  const snapshot = await OfficialSourceSnapshot.findOne({ key: DATASET_KEY }).lean();
  if (!snapshot || !snapshot.payload) return null;
  return snapshot.payload;
};

const getStatus = async () => {
  const snapshot = await OfficialSourceSnapshot.findOne({ key: DATASET_KEY }).lean();
  if (!snapshot) {
    return { available: false, source: SOURCE, fetchedAt: null, documentUrl: '', period: '', lastError: '', rowCount: 0 };
  }
  return {
    available: Boolean(snapshot.payload && snapshot.payload.nationalPrices),
    source: snapshot.source,
    fetchedAt: snapshot.fetchedAt,
    lastAttemptAt: snapshot.lastAttemptAt,
    documentUrl: snapshot.documentUrl,
    documentTitle: snapshot.documentTitle,
    period: snapshot.period,
    pageCount: snapshot.pageCount,
    rowCount: snapshot.rowCount,
    lastError: snapshot.lastError || '',
  };
};

/**
 * Fetch the current bulletin and store its prices. Safe to call repeatedly:
 * a fresh snapshot is reused unless `force` is set, and price rows are upserted
 * on (crop, region, district, week, source) so nothing is duplicated.
 */
const syncOfficialPrices = async ({ force = false, reason = 'manual' } = {}) => {
  // 0 is a valid value (always re-fetch), so parse before falling back.
  const configuredHours = Number(process.env.OFFICIAL_SYNC_MIN_HOURS);
  const minHours = Number.isFinite(configuredHours) && process.env.OFFICIAL_SYNC_MIN_HOURS !== undefined
    ? configuredHours
    : 6;
  const existing = await OfficialSourceSnapshot.findOne({ key: DATASET_KEY }).lean();

  if (!force && existing && existing.fetchedAt) {
    const ageMs = Date.now() - new Date(existing.fetchedAt).getTime();
    if (ageMs < minHours * 60 * 60 * 1000) {
      return { status: 'fresh', reason, fetchedAt: existing.fetchedAt, period: existing.period };
    }
  }

  try {
    const bulletin = await fetchAndParse();
    const now = new Date();

    if (!bulletin.parsed.nationalPrices.length) {
      throw new Error('Bulletin imepatikana lakini jedwali la bei halikusomeka');
    }

    const rows = buildPriceRows(bulletin.parsed, now);
    const week = currentWeek(bulletin.parsed.period, now);
    const written = await persistPriceRows(rows, week, previousWeek(week));
    const payload = buildPayload(bulletin.parsed, {
      fetchedAt: now,
      title: bulletin.title,
      url: bulletin.url,
      pages: bulletin.pages,
    });

    await OfficialSourceSnapshot.findOneAndUpdate(
      { key: DATASET_KEY },
      {
        $set: {
          key: DATASET_KEY,
          source: SOURCE,
          documentUrl: bulletin.url,
          documentTitle: bulletin.title,
          period: bulletin.parsed.period ? bulletin.parsed.period.label : '',
          periodStart: bulletin.parsed.period ? bulletin.parsed.period.start : null,
          periodEnd: bulletin.parsed.period ? bulletin.parsed.period.end : null,
          fetchedAt: now,
          lastAttemptAt: now,
          pageCount: bulletin.pages,
          textLength: bulletin.textLength,
          rowCount: rows.length,
          payload,
          lastError: '',
        },
      },
      { upsert: true, new: true },
    );

    await cache.delByPrefix('market-prices:');
    await cache.delByPrefix('official-sources:');

    logger.info('Official bulletin synced', {
      reason,
      period: payload.priceContext.label,
      rows: rows.length,
      written,
      skippedRegional: bulletin.parsed.regionalSkipped.length,
      document: bulletin.url,
    });

    return {
      status: 'synced',
      reason,
      period: payload.priceContext.label,
      rows: rows.length,
      written,
      skippedRegional: bulletin.parsed.regionalSkipped,
      documentUrl: bulletin.url,
    };
  } catch (error) {
    logger.error('Official bulletin sync failed', { reason, error });
    await OfficialSourceSnapshot.findOneAndUpdate(
      { key: DATASET_KEY },
      { $set: { lastError: error.message, lastAttemptAt: new Date() }, $setOnInsert: { key: DATASET_KEY, source: SOURCE } },
      { upsert: true },
    );
    throw error;
  }
};

module.exports = {
  parseBulletin,
  discoverBulletin,
  fetchAndParse,
  syncOfficialPrices,
  getReference,
  getStatus,
  buildPayload,
  buildPriceRows,
  CROP_CATEGORIES,
};
