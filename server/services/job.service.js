// Input shaping and privacy rules for jobs. Pure functions only.

const BENEFITS = ['food', 'water', 'transport', 'tools', 'lodging'];
const PAYDAYS = ['same_day', 'weekly', 'month_end', 'on_completion'];
const DURATION_UNITS = ['day', 'week', 'month'];
const WEEK_DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const HIRED_STATUSES = ['accepted', 'completion_requested', 'completed'];

const text = (value, max) => String(value ?? '').trim().slice(0, max);

const uniqueTexts = (values, { max = 10, length = 30 } = {}) => {
  if (!Array.isArray(values)) return [];
  const clean = values
    .filter((value) => typeof value === 'string')
    .map((value) => text(value, length))
    .filter(Boolean);
  return [...new Set(clean)].slice(0, max);
};

const webUrl = (value) => {
  const url = text(value, 500);
  return /^https?:\/\/\S+$/i.test(url) ? url : '';
};

const rows = (values, max) => (
  Array.isArray(values)
    ? values.filter((row) => row && typeof row === 'object').slice(0, max)
    : []
);

// Structured vacancy fields present in a request body (create and update).
const vacancyFields = (body = {}) => {
  const out = {};
  if (body.skills !== undefined) out.skills = uniqueTexts(body.skills);
  if (body.benefits !== undefined) {
    out.benefits = BENEFITS.filter((item) => (body.benefits || []).includes(item));
  }
  if (body.payday !== undefined) out.payday = PAYDAYS.includes(body.payday) ? body.payday : '';
  if (body.workHours !== undefined) out.workHours = text(body.workHours, 80);
  if (body.durationValue !== undefined) {
    const value = Math.round(Number(body.durationValue));
    out.durationValue = value > 0 ? Math.min(value, 366) : 0;
  }
  if (body.durationUnit !== undefined && DURATION_UNITS.includes(body.durationUnit)) {
    out.durationUnit = body.durationUnit;
  }
  return out;
};

const applicationFields = (body = {}) => {
  const years = Number(body.experienceYears);
  const start = body.availableFrom ? new Date(body.availableFrom) : null;
  return {
    message: text(body.message, 1000),
    experience: text(body.experience, 500),
    skills: uniqueTexts(body.skills),
    experienceYears: years > 0 ? Math.min(Math.round(years), 60) : 0,
    availableFrom: start && !Number.isNaN(start.getTime()) ? start : null,
    documents: rows(body.documents, 5)
      .map((row) => ({ name: text(row.name, 120) || 'Nyaraka', url: webUrl(row.url) }))
      .filter((row) => row.url),
  };
};

// Verification states are never taken from the client: a changed referee or
// certificate starts over as unverified, an untouched one keeps its state.
const workerProfileFields = (body = {}, current = {}) => {
  const out = {};
  if (body.available !== undefined) out.available = Boolean(body.available);
  if (body.days !== undefined) {
    out.days = WEEK_DAYS.filter((day) => (body.days || []).includes(day));
  }
  if (body.skillYears !== undefined) {
    const seen = new Set();
    out.skillYears = rows(body.skillYears, 8)
      .map((row) => ({
        name: text(row.name, 30),
        years: Math.min(Math.max(Math.round(Number(row.years)) || 0, 0), 60),
      }))
      .filter((row) => row.name && !seen.has(row.name) && seen.add(row.name));
  }
  if (body.history !== undefined) {
    out.history = rows(body.history, 10)
      .map((row) => ({
        title: text(row.title, 120),
        employer: text(row.employer, 120),
        period: text(row.period, 60),
      }))
      .filter((row) => row.title);
  }
  if (body.referees !== undefined) {
    out.referees = rows(body.referees, 5)
      .map((row) => {
        const next = {
          name: text(row.name, 80),
          relation: text(row.relation, 80),
          phone: text(row.phone, 20),
        };
        const same = (current.referees || []).find(
          (old) => old.name === next.name && old.phone === next.phone
        );
        return { ...next, status: same ? same.status : 'unverified' };
      })
      .filter((row) => row.name);
  }
  if (body.certificates !== undefined) {
    out.certificates = rows(body.certificates, 10)
      .map((row) => {
        const next = { name: text(row.name, 120), url: webUrl(row.url) };
        const same = (current.certificates || []).find(
          (old) => old.name === next.name && old.url === next.url
        );
        return { ...next, status: same ? same.status : 'unverified' };
      })
      .filter((row) => row.name);
  }
  return out;
};

const isHired = (status) => HIRED_STATUSES.includes(status);

// Phone numbers are shared only once the employer has accepted the worker.
const canSeeWorkerPhone = ({ status, isApplicant = false }) => isApplicant || isHired(status);

// Change to `acceptedCount` when an application moves between two states.
const hiredDelta = (from, to) => Number(isHired(to)) - Number(isHired(from));

module.exports = {
  BENEFITS,
  PAYDAYS,
  DURATION_UNITS,
  WEEK_DAYS,
  HIRED_STATUSES,
  vacancyFields,
  applicationFields,
  workerProfileFields,
  isHired,
  canSeeWorkerPhone,
  hiredDelta,
};
