const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildForecastUrl, normalizeBaseUrl } = require('../services/weather.service');

const DEFAULT = 'https://api.open-meteo.com/v1/forecast';

test('normalizeBaseUrl keeps a valid http(s) URL and falls back otherwise', () => {
  assert.equal(normalizeBaseUrl('https://weather.example.com/v1/forecast'), 'https://weather.example.com/v1/forecast');
  assert.equal(normalizeBaseUrl('http://localhost:9000/forecast'), 'http://localhost:9000/forecast');
  assert.equal(normalizeBaseUrl(''), DEFAULT);
  assert.equal(normalizeBaseUrl('   '), DEFAULT);
  assert.equal(normalizeBaseUrl(null), DEFAULT);
  assert.equal(normalizeBaseUrl('not a url'), DEFAULT);
  assert.equal(normalizeBaseUrl('file:///etc/passwd'), DEFAULT);
});

test('buildForecastUrl uses the default source and includes Katavi coordinates and days', () => {
  const url = buildForecastUrl(-6.346, 31.072, 7, null);
  assert.ok(url.startsWith(`${DEFAULT}?`));
  assert.ok(url.includes('latitude=-6.346'));
  assert.ok(url.includes('longitude=31.072'));
  assert.ok(url.includes('timezone=Africa/Dar_es_Salaam'));
  assert.ok(url.includes('forecast_days=7'));
});

test('buildForecastUrl honours the configured source and API key', () => {
  const url = buildForecastUrl(-6.8, 30.4, 3, { baseUrl: 'https://weather.example.com/forecast', apiKey: 'abc 123' });
  assert.ok(url.startsWith('https://weather.example.com/forecast?'));
  assert.ok(url.includes('forecast_days=3'));
  assert.ok(url.includes('&apikey=abc%20123'));
});

test('buildForecastUrl ignores an empty baseUrl saved in settings', () => {
  const url = buildForecastUrl(-6.8, 30.4, 5, { baseUrl: '' });
  assert.ok(url.startsWith(`${DEFAULT}?`));
});
