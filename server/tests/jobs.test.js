const test = require('node:test');
const assert = require('node:assert/strict');
const j = require('../services/job.service');

test('vacancy fields keep known values and drop the rest', () => {
  assert.deepEqual(j.vacancyFields({
    skills: ['Kuvuna', 'Kuvuna', ' '], benefits: ['food', 'gold'], payday: 'never', durationValue: 9999,
  }), { skills: ['Kuvuna'], benefits: ['food'], payday: '', durationValue: 366 });
  assert.deepEqual(j.vacancyFields({}), {});
});

test('application documents must be web links', () => {
  const out = j.applicationFields({
    documents: [{ name: 'Cheti', url: 'https://x.test/a.pdf' }, { name: 'b', url: 'file:///etc' }, null],
    experienceYears: '4',
  });
  assert.deepEqual(out.documents, [{ name: 'Cheti', url: 'https://x.test/a.pdf' }]);
  assert.equal(out.experienceYears, 4);
  assert.equal(out.availableFrom, null);
});

test('clients cannot verify their own referees or certificates', () => {
  const current = { referees: [{ name: 'Asha', phone: '1', status: 'verified' }] };
  const out = j.workerProfileFields({
    referees: [
      { name: 'Asha', phone: '1', status: 'unverified' },
      { name: 'Asha', phone: '2', status: 'verified' },
    ],
    certificates: [{ name: 'VETA', status: 'verified' }],
  }, current);
  assert.deepEqual(out.referees.map((row) => row.status), ['verified', 'unverified']);
  assert.equal(out.certificates[0].status, 'unverified');
});

test('worker phone is hidden until hired', () => {
  assert.equal(j.canSeeWorkerPhone({ status: 'pending' }), false);
  assert.equal(j.canSeeWorkerPhone({ status: 'shortlisted' }), false);
  assert.equal(j.canSeeWorkerPhone({ status: 'accepted' }), true);
  assert.equal(j.canSeeWorkerPhone({ status: 'pending', isApplicant: true }), true);
});

test('hired count follows people joining and leaving', () => {
  assert.equal(j.hiredDelta('pending', 'accepted'), 1);
  assert.equal(j.hiredDelta('accepted', 'withdrawn'), -1);
  assert.equal(j.hiredDelta('completion_requested', 'accepted'), 0);
  assert.equal(j.hiredDelta('accepted', 'completed'), 0);
});
