const { test } = require('node:test');
const assert = require('node:assert');
const mongoose = require('mongoose');
const {
  seasonOf,
  summarizeSeason,
  activityTotals,
  upcomingHarvests,
  buildSeasonHistory,
  performanceYears,
  activityFields,
  harvestFields,
} = require('../services/farm.service');
const FarmActivity = require('../models/FarmActivity');
const Planting = require('../models/Planting');

test('seasonOf maps dates to Katavi cropping seasons', () => {
  assert.strictEqual(seasonOf('2025-11-10'), '2025-A');
  assert.strictEqual(seasonOf('2026-02-01'), '2025-A');
  assert.strictEqual(seasonOf('2026-06-15'), '2026-B');
  assert.strictEqual(seasonOf('2026-10-01'), '2026-A');
  assert.strictEqual(seasonOf('not-a-date'), '');
});

test('summarizeSeason adds acres, costs and yield gap', () => {
  const summary = summarizeSeason({
    plantings: [
      { acres: 2, status: 'harvested', estimatedYieldKg: 1200, actualYieldKg: 1000 },
      { acres: 3, status: 'growing', estimatedYieldKg: 1800, actualYieldKg: 0 },
    ],
    activities: [
      { type: 'fertilizer', cost: 80000 },
      { type: 'harvest', cost: 20000 },
      { type: 'land_prep', cost: 0 },
    ],
  });

  assert.strictEqual(summary.plantings, 2);
  assert.strictEqual(summary.harvested, 1);
  assert.strictEqual(summary.acres, 5);
  assert.strictEqual(summary.estimatedYieldKg, 3000);
  assert.strictEqual(summary.actualYieldKg, 1000);
  assert.strictEqual(summary.yieldGapKg, -2000);
  assert.strictEqual(summary.totalCost, 100000);
  assert.strictEqual(summary.costPerAcre, 20000);
});

test('activityTotals groups production costs by activity type', () => {
  const totals = activityTotals([
    { type: 'fertilizer', cost: 5000 },
    { type: 'fertilizer', cost: 2500 },
    { type: 'pesticide', cost: 1000 },
  ]);

  assert.strictEqual(totals.totalCost, 8500);
  assert.deepStrictEqual(totals.byType[0], { type: 'fertilizer', count: 2, cost: 7500 });
});

test('upcomingHarvests only lists open plantings inside the window', () => {
  const from = new Date('2026-05-01T00:00:00Z');
  const reminders = upcomingHarvests([
    { _id: 'a', cropName: 'Mahindi', status: 'growing', expectedHarvestDate: '2026-05-10T00:00:00Z' },
    { _id: 'b', cropName: 'Mpunga', status: 'harvested', expectedHarvestDate: '2026-05-05T00:00:00Z' },
    { _id: 'c', cropName: 'Maharage', status: 'growing', expectedHarvestDate: '2026-06-30T00:00:00Z' },
    { _id: 'd', cropName: 'Alizeti', status: 'planted', expectedHarvestDate: null },
  ], { days: 14, from });

  assert.strictEqual(reminders.length, 1);
  assert.strictEqual(reminders[0].cropName, 'Mahindi');
  assert.strictEqual(reminders[0].daysLeft, 9);
});

test('buildSeasonHistory rolls plantings and activities into seasons', () => {
  const history = buildSeasonHistory({
    plantings: [
      { _id: 'p1', cropName: 'Mahindi', season: '2025-A', acres: 2, plantingDate: '2025-11-01', status: 'harvested', actualYieldKg: 900, estimatedYieldKg: 1000 },
      { _id: 'p2', cropName: 'Mpunga', season: '2026-B', acres: 1, plantingDate: '2026-05-01', status: 'growing' },
    ],
    activities: [
      { planting: 'p1', type: 'fertilizer', cost: 30000 },
      { planting: null, date: '2025-12-01', type: 'weeding', cost: 10000 },
      { planting: 'p2', type: 'planting', cost: 5000 },
    ],
  });

  assert.strictEqual(history.length, 2);
  assert.strictEqual(history[0].season, '2026-B');
  assert.strictEqual(history[0].totalCost, 5000);
  assert.strictEqual(history[1].season, '2025-A');
  assert.strictEqual(history[1].totalCost, 40000);
  assert.strictEqual(history[1].yieldGapKg, -100);
});

test('performanceYears rolls harvests and costs into calendar years', () => {
  const years = performanceYears({
    harvests: [
      { cropName: 'Mahindi', quantityKg: 1200, revenue: 720000, harvestDate: '2024-04-12T00:00:00Z', season: '2024-B' },
      { cropName: 'Mpunga', quantityKg: 800, revenue: 640000, harvestDate: '2024-06-10T00:00:00Z', season: '2024-B' },
      { cropName: 'Mahindi', quantityKg: 900, revenue: 540000, harvestDate: null, season: '2023-A' },
    ],
    activities: [
      { type: 'fertilizer', cost: 300000, date: '2024-02-01T00:00:00Z' },
      { type: 'weeding', cost: 100000, date: '2024-03-01T00:00:00Z' },
      { type: 'transport', cost: 50000, date: '2023-11-20T00:00:00Z' },
    ],
  });

  assert.deepStrictEqual(years.map((row) => row.year), [2023, 2024]);
  assert.strictEqual(years[1].revenue, 1360000);
  assert.strictEqual(years[1].cost, 400000);
  assert.strictEqual(years[1].profit, 960000);
  assert.strictEqual(years[1].productionKg, 2000);
  assert.deepStrictEqual(years[1].crops, [
    { cropName: 'Mahindi', quantityKg: 1200 },
    { cropName: 'Mpunga', quantityKg: 800 },
  ]);
  assert.strictEqual(years[0].profit, 490000);
});

test('activityFields saves workers, labour and input costs and sums the total', () => {
  assert.deepStrictEqual(
    activityFields({ workers: 3, laborCost: 30000, inputCost: 114000 }),
    { workers: 3, laborCost: 30000, inputCost: 114000, cost: 144000 },
  );
  // An explicit total cost wins over the sum.
  assert.strictEqual(
    activityFields({ laborCost: 10000, inputCost: 20000, cost: 50000 }).cost,
    50000,
  );
  // Missing or invalid values fall back to zero.
  assert.deepStrictEqual(
    activityFields({ workers: -2, laborCost: 'bad', inputCost: null }),
    { workers: 0, laborCost: 0, inputCost: 0, cost: 0 },
  );
});

test('harvestFields trims and limits the storage and market names', () => {
  assert.deepStrictEqual(
    harvestFields({
      storageLocation: '  Ghala la Majimoto  ',
      marketName: '  Ushirika wa Mpunga Usevya ',
    }),
    {
      storageLocation: 'Ghala la Majimoto',
      marketName: 'Ushirika wa Mpunga Usevya',
    },
  );
  assert.deepStrictEqual(harvestFields({}), { storageLocation: '', marketName: '' });
  assert.strictEqual(harvestFields({ marketName: 'x'.repeat(200) }).marketName.length, 120);
});

test('FarmActivity schema stores workers and split costs', () => {
  const id = new mongoose.Types.ObjectId();
  const row = new FarmActivity({
    user: id,
    farm: id,
    type: 'planting',
    workers: 3,
    laborCost: 30000,
    inputCost: 114000,
    cost: 144000,
  });
  assert.strictEqual(row.workers, 3);
  assert.strictEqual(row.laborCost, 30000);
  assert.strictEqual(row.inputCost, 114000);
  assert.strictEqual(row.cost, 144000);
  assert.strictEqual(row.validateSync(), undefined);

  const defaults = new FarmActivity({ user: id, farm: id, type: 'weeding' });
  assert.strictEqual(defaults.workers, 0);
  assert.strictEqual(defaults.laborCost, 0);
  assert.strictEqual(defaults.inputCost, 0);

  const bad = new FarmActivity({ user: id, farm: id, laborCost: -1 });
  assert.ok(bad.validateSync().errors.laborCost);
});

test('Planting schema stores the harvest storage and market names', () => {
  const id = new mongoose.Types.ObjectId();
  const row = new Planting({
    user: id,
    farm: id,
    cropName: 'Mpunga Supa',
    storageLocation: '  Ghala la Majimoto  ',
    marketName: 'Ushirika wa Mpunga Usevya',
  });
  assert.strictEqual(row.storageLocation, 'Ghala la Majimoto');
  assert.strictEqual(row.marketName, 'Ushirika wa Mpunga Usevya');
  assert.strictEqual(row.validateSync(), undefined);

  const defaults = new Planting({ user: id, farm: id, cropName: 'Mahindi' });
  assert.strictEqual(defaults.storageLocation, '');
  assert.strictEqual(defaults.marketName, '');

  const tooLong = new Planting({
    user: id,
    farm: id,
    cropName: 'Mahindi',
    marketName: 'x'.repeat(121),
  });
  assert.ok(tooLong.validateSync().errors.marketName);
});
