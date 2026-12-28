const WeatherConfig = require('../models/WeatherConfig');

const DEFAULT_TTL = 60 * 60 * 1000; // 1 hour
const cache = new Map();

const WMO_CODES = {
  0: 'Clear sky',
  1: 'Mainly clear', 2: 'Partly cloudy', 3: 'Overcast',
  45: 'Fog', 48: 'Rime fog',
  51: 'Light drizzle', 53: 'Moderate drizzle', 55: 'Dense drizzle',
  56: 'Freezing drizzle', 57: 'Heavy freezing drizzle',
  61: 'Slight rain', 63: 'Moderate rain', 65: 'Heavy rain',
  66: 'Light freezing rain', 67: 'Heavy freezing rain',
  71: 'Slight snow', 73: 'Moderate snow', 75: 'Heavy snow',
  77: 'Snow grains',
  80: 'Slight rain showers', 81: 'Moderate rain showers', 82: 'Violent rain showers',
  85: 'Slight snow showers', 86: 'Heavy snow showers',
  95: 'Thunderstorm', 96: 'Thunderstorm with slight hail', 99: 'Thunderstorm with heavy hail',
};

const WEATHER_DESCRIPTIONS = {
  0: 'Anga wazi',
  1: 'Anga wazi kwa sehemu', 2: 'Anga na mawingu', 3: 'Mawingu mengi',
  45: 'Ukungu', 48: 'Ukungu baridi',
  51: 'Mvua nyepesi', 53: 'Mvua wastani', 55: 'Mvua nzito',
  61: 'Mvua kidogo', 63: 'Mvua wastani', 65: 'Mvua kubwa',
  71: 'Theluji kidogo', 73: 'Theluji wastani', 75: 'Theluji nzito',
  80: 'Mvua chache', 81: 'Mvua wastani', 82: 'Mvua kubwa sana',
  95: 'Dondoko la umeme', 96: 'Dondoko la umeme na mvua',
};

const getWeatherDescription = (code) => WEATHER_DESCRIPTIONS[code] || 'Hali ya hewa haijulikani';

// Read weather source config (cached in memory for 5 minutes). Falls back to Open-Meteo defaults.
let configCache = { data: null, time: 0 };
const getConfig = async () => {
  if (configCache.data && Date.now() - configCache.time < 5 * 60 * 1000) return configCache.data;
  try {
    let config = await WeatherConfig.findOne({ key: 'config' });
    configCache = { data: config, time: Date.now() };
    return config;
  } catch (e) {
    return null;
  }
};

const DEFAULT_WEATHER_BASE_URL = 'https://api.open-meteo.com/v1/forecast';

// Accept only a valid http(s) URL from settings. Anything else falls back to Open-Meteo.
const normalizeBaseUrl = (value) => {
  const raw = String(value || '').trim();
  if (!raw) return DEFAULT_WEATHER_BASE_URL;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return raw;
  } catch (e) { /* invalid URL */ }
  return DEFAULT_WEATHER_BASE_URL;
};

const buildForecastUrl = (lat, lon, days, config) => {
  const baseUrl = normalizeBaseUrl(config && config.baseUrl);
  const key = config && config.apiKey ? `&apikey=${encodeURIComponent(config.apiKey)}` : '';
  return `${baseUrl}?latitude=${lat}&longitude=${lon}&current=temperature_2m,relative_humidity_2m,apparent_temperature,wind_speed_10m,weather_code,uv_index,precipitation&hourly=temperature_2m,precipitation_probability,precipitation,weather_code&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,wind_speed_10m_max,sunrise,sunset,uv_index_max&timezone=Africa/Dar_es_Salaam&forecast_days=${days}${key}`;
};

// Weather requests must never hang the API. Abort after 10 seconds.
const requestForecast = async (url, timeoutMs = 10000) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`Weather API error: ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
};

const fetchWeatherByCoords = async (lat, lon, days = 7) => {
  const cacheKey = `weather_${lat}_${lon}_${days}`;
  const cached = cache.get(cacheKey);
  const config = await getConfig();
  const ttl = (config && config.cacheMinutes ? config.cacheMinutes : 60) * 60 * 1000;
  if (cached && Date.now() - cached.time < ttl) return cached.data;

  const url = buildForecastUrl(lat, lon, days, config);

  let data;
  try {
    data = await requestForecast(url);
  } catch (primaryError) {
    console.error('Weather primary source failed:', primaryError.message);
    const fallbackUrl = buildForecastUrl(lat, lon, days, { baseUrl: DEFAULT_WEATHER_BASE_URL });
    if (fallbackUrl === url) throw primaryError;
    data = await requestForecast(fallbackUrl);
  }

  const result = {
    current: {
      temperature: data.current?.temperature_2m,
      apparentTemperature: data.current?.apparent_temperature,
      humidity: data.current?.relative_humidity_2m,
      windSpeed: data.current?.wind_speed_10m,
      weatherCode: data.current?.weather_code,
      description: getWeatherDescription(data.current?.weather_code),
      uvIndex: data.current?.uv_index,
      precipitation: data.current?.precipitation,
    },
    hourly: (data.hourly?.time || []).map((time, i) => ({
      time,
      temperature: data.hourly.temperature_2m[i],
      precipitationProbability: data.hourly.precipitation_probability?.[i],
      precipitation: data.hourly.precipitation?.[i],
      weatherCode: data.hourly.weather_code?.[i],
      description: getWeatherDescription(data.hourly.weather_code?.[i]),
    })),
    daily: data.daily?.time?.map((date, i) => ({
      date,
      maxTemp: data.daily.temperature_2m_max[i],
      minTemp: data.daily.temperature_2m_min[i],
      precipitation: data.daily.precipitation_sum[i],
      precipitationProbability: data.daily.precipitation_probability_max[i],
      windSpeed: data.daily.wind_speed_10m_max[i],
      weatherCode: data.daily.weather_code[i],
      description: getWeatherDescription(data.daily.weather_code[i]),
      sunrise: data.daily.sunrise?.[i] || null,
      sunset: data.daily.sunset?.[i] || null,
      uvIndexMax: data.daily.uv_index_max?.[i] ?? null,
    })) || [],
  };

  cache.set(cacheKey, { data: result, time: Date.now() });
  return result;
};

const getFarmingAdvisory = (weatherCode, temperature) => {
  const advisories = [];

  if ([0, 1].includes(weatherCode)) {
    advisories.push({ type: 'info', message: 'Ni wakati mzuri wa shughuli za nje za kilimo' });
  } else if ([51, 53, 55, 61, 63, 65, 80, 81, 82].includes(weatherCode)) {
    advisories.push({ type: 'warning', message: 'Kuna mvua - epuka kufanya matumizi ya dawa za kilimo' });
  } else if ([95, 96, 99].includes(weatherCode)) {
    advisories.push({ type: 'danger', message: 'Dondoko la umeme - omba nafasi salama!' });
  }

  if (temperature > 35) {
    advisories.push({ type: 'warning', message: 'Joto kubwa - hakikisha mimea ina maji ya kutosha' });
  } else if (temperature < 10) {
    advisories.push({ type: 'info', message: 'Baridi - kulinda miche mipya' });
  }

  return advisories;
};

const SHORT_MONTHS = ['Jan', 'Feb', 'Mac', 'Apr', 'Mei', 'Jun', 'Jul', 'Ago', 'Sep', 'Okt', 'Nov', 'Des'];

const shortDate = (iso) => {
  const d = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getDate()} ${SHORT_MONTHS[d.getMonth()]}`;
};

// Weather alerts derived from the 7-day forecast: heavy rain, strong wind, drought.
const getWeatherAlerts = (daily = []) => {
  const alerts = [];
  const rainDays = daily.filter((d) => Number(d.precipitation || 0) >= 20);
  if (rainDays.length) {
    const peak = rainDays.reduce((a, b) => (Number(b.precipitation) > Number(a.precipitation) ? b : a));
    alerts.push({
      type: 'heavy_rain',
      severity: 'danger',
      title: 'Mvua kubwa',
      message: `Mvua kubwa inatarajiwa ${shortDate(peak.date)} (${Math.round(peak.precipitation)} mm). Kinga mazao na fanya mifereji ya maji.`,
      date: peak.date,
    });
  }
  const windDays = daily.filter((d) => Number(d.windSpeed || 0) >= 25);
  if (windDays.length) {
    const peak = windDays.reduce((a, b) => (Number(b.windSpeed) > Number(a.windSpeed) ? b : a));
    alerts.push({
      type: 'strong_wind',
      severity: 'warning',
      title: 'Upepo mkali',
      message: `Upepo mkali unatarajiwa ${shortDate(peak.date)} (hadi ${Math.round(peak.windSpeed)} km/h). Imarisha mimea mirefu na simamisha unyunyiziaji.`,
      date: peak.date,
    });
  }
  const weekRain = daily.reduce((sum, d) => sum + Number(d.precipitation || 0), 0);
  if (daily.length && weekRain < 2) {
    alerts.push({
      type: 'drought',
      severity: 'warning',
      title: 'Ukame',
      message: 'Mvua ni ndogo sana katika siku 7 zijazo. Mwagilia mazao na chelewesha kupanda.',
    });
  }
  return alerts;
};

module.exports = { fetchWeatherByCoords, getWeatherDescription, getFarmingAdvisory, getWeatherAlerts, WMO_CODES, WEATHER_DESCRIPTIONS, buildForecastUrl, normalizeBaseUrl };