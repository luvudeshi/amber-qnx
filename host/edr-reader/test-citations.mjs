#!/usr/bin/env node
/*
 * Amber - unit tests for the AI reader's citation checker and fact table (no model needed;
 * the model-endpoint tests start a throwaway local HTTP server).
 *   node host/edr-reader/test-citations.mjs
 * SPDX-License-Identifier: Apache-2.0
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkSentence, checkNarrative, extractNumbers, computeFacts, templateNarrative, reconstruct, renderMarkdown,
  nonFiniteFields, runVerify }
  from './reader.mjs';

/* fact fixture in the reader's own format (values as in the frontal scenario record) */
const n = (v, unit, dec, o = {}) => ({ v, unit, dec, signFree: !!o.signFree, rel: o.rel ?? null, side: o.side ?? null });
const bef = (v, dec) => n(v, 's', dec, { rel: 'before' });
const aft = (v) => n(v, 'ms', 0, { rel: 'after' });
const FACTS = [
  { id: 'F1', label: 'Record sequence number', value: '1', numbers: [n(1, 'count', 0)] },
  { id: 'F2', label: 'Integrity status', value: 'PASS: ... signer key pinned', numbers: [], state: { integrity: 'pass', othersFailed: false } },
  { id: 'F5', label: 'Record locked / airbag deployment flag', value: 'locked: yes; airbag deployment flag: set', numbers: [],
    state: { locked: true, airbag: true } },
  { id: 'F6', label: 'Speed at time zero', value: '60.1 km/h', numbers: [n(60.1, 'kmh', 1)] },
  { id: 'F7', label: 'Speed at the earliest pre-crash sample (4.85 s before time zero; 5.0 s point not in buffer)', value: '90.0 km/h',
    numbers: [bef(4.85, 2), n(90, 'kmh', 1)] },
  { id: 'F8', label: 'Speed 2.5 s before time zero', value: '90.0 km/h', numbers: [bef(2.5, 1), n(90, 'kmh', 1)] },
  { id: 'F9', label: 'Speed 1.0 s before time zero', value: '90.0 km/h', numbers: [bef(1.0, 1), n(90, 'kmh', 1)] },
  { id: 'F10', label: 'Speed 0.5 s before time zero', value: '76.0 km/h', numbers: [bef(0.5, 1), n(76, 'kmh', 1)] },
  { id: 'F11', label: 'Maximum longitudinal delta-V (negative = slowing)', value: '-42.1 km/h at 250 ms after time zero',
    numbers: [n(-42.1, 'kmh', 1, { signFree: true }), aft(250)] },
  { id: 'F12', label: 'Time of maximum delta-V', value: '250 ms after time zero', numbers: [aft(250)] },
  { id: 'F13', label: 'Delta-V at 100 ms after time zero', value: '-3.5 km/h', numbers: [aft(100), n(-3.5, 'kmh', 1, { signFree: true })] },
  { id: 'F15', label: 'Service brake first applied (latest continuous brake run)', value: '0.93 s before time zero; still applied at time zero',
    numbers: [bef(0.93, 2)], state: { brake: { ever: true, atT0: true, released: false, fromBufferStart: false } } },
  { id: 'F16', label: 'Braking deceleration (mean over the latest brake run)', value: '0.90 g (94 samples, from 0.93 s before time zero to time zero)',
    numbers: [n(0.9, 'g', 2, { signFree: true }), n(94, 'count', 0), bef(0.93, 2)], state: { decel: true } },
  { id: 'F17', label: 'Peak longitudinal deceleration in pre-crash samples (up to time zero)', value: '0.91 g at 0.71 s before time zero',
    numbers: [n(0.91, 'g', 2, { signFree: true }), bef(0.71, 2)] },
  { id: 'F18', label: 'ABS activity', value: 'active at time zero; active continuously from 0.93 s before time zero',
    numbers: [bef(0.93, 2)], state: { abs: { ever: true, atT0: true } } },
  { id: 'F19', label: 'Steering wheel angle at time zero (+ = left)', value: '15.0 deg (left)', numbers: [n(15, 'deg', 1, { side: 'left' })],
    state: { side: 'left' } },
  { id: 'F20', label: 'Steering input began (start of the continuous same-direction steering run, |angle| >= 0.5 deg)',
    value: '1.07 s before time zero (0.5 deg left)', numbers: [bef(1.07, 2), n(0.5, 'deg', 1, { side: 'left' })], state: { side: 'left' } },
  { id: 'F21', label: 'Throttle (accelerator pedal) 1.0 s before time zero', value: '15.1%', numbers: [bef(1.0, 1), n(15.1, 'pct', 1)] },
  { id: 'F22', label: 'Throttle at time zero', value: '0.0%', numbers: [n(0, 'pct', 1)] },
  { id: 'F23', label: 'Driver safety belt at time zero', value: 'buckled', numbers: [], state: { belt: true } },
  { id: 'F24', label: 'Lateral acceleration at time zero (+ = left)', value: '0.18 g (left)', numbers: [n(0.18, 'g', 2, { side: 'left' })],
    state: { side: 'left' } },
  { id: 'F25', label: 'Pre-crash data recorded', value: '500 samples at 100 Hz (every 10 ms), from 4.85 s before to 0.14 s after time zero',
    numbers: [n(500, 'count', 0), n(100, 'hz', 0), n(10, 'ms', 0), bef(4.85, 2), n(0.14, 's', 2, { rel: 'after' })] },
  { id: 'F26', label: 'Delta-V data recorded', value: '26 points, every 10 ms from 0 to 250 ms after time zero',
    numbers: [n(26, 'count', 0), n(10, 'ms', 0), n(0, 'ms', 0), aft(250)] },
];
/* the same table with the opposite yes/no states (rear-end style record) */
const FLIP = FACTS.map((f) => {
  if (f.id === 'F5') return { ...f, value: 'locked: no; airbag deployment flag: not set', state: { locked: false, airbag: false } };
  if (f.id === 'F23') return { ...f, value: 'unbuckled', state: { belt: false } };
  if (f.id === 'F18') return { ...f, value: 'not active in pre-crash data (up to time zero)', numbers: [], state: { abs: { ever: false, atT0: false } } };
  if (f.id === 'F15') return { ...f, value: 'brake not applied in pre-crash data (up to time zero)', numbers: [],
    state: { brake: { ever: false, atT0: false, released: false, fromBufferStart: false } } };
  return f;
});

let passed = 0;
const pending = [];
function t(name, fn) {
  const done = (e) => {
    if (e) { console.log(`FAIL ${name}\n     ${e.message}`); process.exitCode = 1; } else { passed++; console.log(`ok   ${name}`); }
  };
  try {
    const r = fn();
    if (r && typeof r.then === 'function') pending.push(r.then(() => done(), done));
    else done();
  } catch (e) { done(e); }
}
const ok = (text, cites, facts = FACTS) => checkSentence({ text, cites }, facts);
const pass = (text, cites, facts) => { const r = ok(text, cites, facts); assert.equal(r.ok, true, `${text}: ${r.reasons.join('; ')}`); };
const fail = (text, cites, re, facts) => {
  const r = ok(text, cites, facts);
  assert.equal(r.ok, false, `should be rejected: ${text}`);
  if (re) assert.match(r.reasons.join(' | '), re, text);
};

/* ------------------------------ original checks ------------------------------ */
t('good sentence passes', () => {
  pass('The maximum longitudinal delta-V was -42.1 km/h, reached 250 ms after time zero.', ['F11', 'F12']);
});
t('wrong number is rejected', () => fail('The vehicle speed at time zero was 70 km/h.', ['F6'], /"70 km\/h.*" not found/));
t('number from an uncited fact is rejected', () => fail('The throttle was 15.1% 1.0 s before time zero.', ['F9'], /"15.1 %" not found/));
t('missing cite is rejected', () => fail('The vehicle speed at time zero was 60.1 km/h.', [], /no fact cited/));
t('invented cite id is rejected', () => fail('The vehicle speed at time zero was 60.1 km/h.', ['F6', 'F99'], /unknown fact id\(s\): F99/));
t('banned word is rejected', () => {
  for (const s of ['The driver was at fault for the crash.', 'The collision was caused by excess speed.',
    'The driver was probably distracted.', 'Rain made the surface slippery.', 'The occupant was injured.',
    'The driver should have braked earlier.']) fail(s, ['F23', 'F15'], /banned wording/);
});
t('ms <-> s conversions are accepted', () => {
  pass('The brake was applied 930 ms before time zero.', ['F15']);
  pass('Delta-V peaked at 42.1 km/h, 0.25 s after time zero.', ['F11', 'F12']);
  fail('The brake was applied 900 ms before time zero.', ['F15']);
});
t('delta-V sign flip and rounding to one fewer decimal', () => {
  pass('The vehicle slowed by 42.1 km/h.', ['F11']);
  pass('The vehicle slowed by 42 km/h.', ['F11']);
  pass('Speed at time zero was 60 km/h.', ['F6']);
  pass('Braking deceleration was 0.9 g.', ['F16']);
  fail('Braking deceleration was 1 g.', ['F16']);                 // two decimals dropped
  fail('Speed at time zero was -60.1 km/h.', ['F6']);              // speed is not sign-free
});
t('unit mismatch is rejected', () => {
  fail('Speed at time zero was 60.1 g.', ['F6']);
  fail('Data were recorded at 500 samples per second.', ['F25']);
  pass('Data were recorded as 500 samples at 100 Hz.', ['F25']);
});
t('number extraction: decimals, negatives, units, ids ignored', () => {
  const xs = extractNumbers('Delta-V was −42.1 km/h [F11] at 250ms; brake 0.93 s; 15.0 deg; 15.1%; time zero; Part 563.');
  assert.deepEqual(xs.map((x) => [x.x, x.unit]), [[-42.1, 'kmh'], [250, 'ms'], [0.93, 's'], [15, 'deg'], [15.1, 'pct']]);
});
t('pairing: value and time must come from the same cited fact', () => {
  pass('The vehicle was travelling at 76.0 km/h 0.5 s before time zero.', ['F10']);
  pass('The speed was 90.0 km/h 2.5 s before time zero, and 76.0 km/h 0.5 s before time zero.', ['F8', 'F10']);
  fail('The vehicle was travelling at 76.0 km/h 2.5 s before time zero.', ['F8', 'F10'], /no cited fact gives that value at that time/);
  fail('The speed was 90.0 km/h 2.5 s before time zero and was 90.0 km/h until time zero.', ['F8', 'F6'], /stated at time zero/);
  pass('The vehicle speed at time zero was 60.1 km/h.', ['F6']);
  pass('Speed fell from 90.0 km/h at 2.5 s before time zero to 76.0 km/h at 0.5 s before time zero.', ['F8', 'F10']);
  fail('Speed fell from 76.0 km/h at 2.5 s before time zero to 90.0 km/h at 0.5 s before time zero.', ['F8', 'F10']);
});
t('speed trend words must match the cited speeds', () => {
  pass('The speed decreased from 90.0 km/h to 76.0 km/h.', ['F8', 'F10']);
  pass('The speed decreased from 90.0 km/h to 60.1 km/h at time zero.', ['F8', 'F6']);
  fail('The speed increased from 76.0 km/h to 90.0 km/h.', ['F8', 'F10'], /speed increase/);
  fail('The speed decreased to 90.0 km/h 2.5 s before time zero.', ['F8'], /only one speed fact/);
  pass('The lateral acceleration at time zero was 0.18 g.', ['F24']); // "acceleration" is not a trend word
});
t('checkNarrative splits accepted and rejected', () => {
  const r = checkNarrative({ sentences: [
    { text: 'The vehicle speed at time zero was 60.1 km/h.', cites: ['F6'] },
    { text: 'The vehicle speed at time zero was 61.1 km/h.', cites: ['F6'] },
  ] }, FACTS);
  assert.equal(r.accepted.length, 1);
  assert.equal(r.rejected.length, 1);
  assert.equal(checkNarrative({ nope: 1 }, FACTS).rejected.length, 1);
  assert.equal(checkNarrative(null, FACTS).rejected.length, 1);
});

/* ------------------------- review fixes: checker ------------------------- */
t('yes/no facts must agree with the record (belt, airbag flag, lock, ABS, brake, integrity)', () => {
  fail('The driver safety belt was unbuckled at time zero.', ['F23'], /safety belt: sentence says not buckled/);
  fail('The driver was not wearing the seat belt.', ['F23'], /safety belt/);
  pass('The driver safety belt was buckled at time zero.', ['F23']);
  fail('The driver safety belt was buckled at time zero.', ['F23'], /sentence says buckled/, FLIP);
  pass('The driver safety belt was unbuckled at time zero.', ['F23'], FLIP);
  fail('The record is not locked and the airbag deployment flag is not set.', ['F5'], /record lock.*\|.*airbag deployment flag/);
  pass('The record is locked and the airbag deployment flag is set.', ['F5']);
  pass('The record is not locked and the airbag deployment flag is not set.', ['F5'], FLIP);
  fail('The airbag deployed at 250 ms.', ['F5', 'F12'], /only the airbag deployment flag/);
  fail('ABS was not active at any point before time zero.', ['F18'], /ABS was not active/);
  fail('ABS was active 0.93 s before time zero.', ['F18'], /ABS was active/, FLIP);
  pass('ABS was active at time zero.', ['F18']);
  fail('The service brake was not applied before time zero.', ['F15'], /brake was not applied/);
  fail('The service brake was released 0.93 s before time zero.', ['F15'], /brake was released/);
  fail('The driver braked before time zero.', ['F15'], /brake was applied/, FLIP);
  pass('The service brake was first applied 0.93 s before time zero and was still applied at time zero.', ['F15']);
  fail('The record failed integrity verification.', ['F2'], /failed or was altered/);
  pass('Record 1 passed integrity verification.', ['F1', 'F2']);
  fail('The driver safety belt was buckled at time zero.', ['F6'], /without citing F23/);
});
t('spelled-out numbers are read whole and rejected', () => {
  const xs = extractNumbers('ninety km/h; sixty km/h; seventy km/h; eighty km/h; fifty km/h; thirteen km/h; forty-two km/h; zero');
  assert.deepEqual(xs.map((x) => x.x), [90, 60, 70, 80, 50, 13, 42, 0]);
  assert.ok(xs.every((x) => x.word));
  assert.equal(extractNumbers('at time zero').length, 0);           // "time zero" is a name
  fail('The vehicle was travelling at ninety km/h at time zero.', ['F6'], /spelled-out number "ninety km\/h"/);
  fail('The vehicle speed at time zero was eighty kilometres per hour.', ['F6'], /spelled-out/);
  fail('Two occupants were in the vehicle, which was travelling at 60.1 km/h at time zero.', ['F6'], /spelled-out number "Two"/);
  fail('Delta-V reached thirteen km/h at 100 ms after time zero.', ['F13'], /spelled-out/);
});
t('unknown units are rejected; bare numbers only match counts', () => {
  fail('The speed 2.5 s before time zero was 90.0 mph.', ['F8'], /unit that is not in the facts/);
  fail('The braking deceleration was 0.90 m/s2.', ['F16'], /unit that is not in the facts/);
  fail('The steering wheel angle 1.0 s before time zero was 15.1.', ['F9', 'F21'], /"15.1" not found/);
  pass('The speed at time zero was 60.1 km per hour.', ['F6']);
  pass('The speed at time zero was 60.1 kilometres per hour.', ['F6']);
  pass('The record holds 26 delta-V points.', ['F26']);
});
t('direction: before/after time zero, left/right, steering sign, delta-V gain', () => {
  fail('The service brake was first applied 0.93 s after time zero.', ['F15'], /"0.93 s after" not found/);
  fail('The speed was 90.0 km/h 2.5 s after time zero.', ['F8']);
  fail('The maximum delta-V of -42.1 km/h was reached 250 ms before time zero.', ['F11']);
  fail('Peak deceleration of 0.91 g occurred 0.71 s after time zero.', ['F17']);
  fail('The service brake was applied -0.93 s after time zero.', ['F15'], /minus sign/);
  pass('The service brake was applied at -0.93 s.', ['F15']);
  fail('The service brake was applied after time zero.', ['F15'], /"after time zero"/);
  fail('The steering wheel angle at time zero was 15.0 degrees to the right.', ['F19'], /says "right"/);
  fail('The steering wheel angle at time zero was -15.0 deg.', ['F19'], /"-15.0 deg" not found/);
  fail('The lateral acceleration at time zero was 0.18 g to the right.', ['F24']);
  pass('The steering wheel angle at time zero was 15.0 degrees to the left.', ['F19']);
  pass('Steering input began 1.07 s before time zero and reached 15.0 degrees to the left at time zero.', ['F20', 'F19']);
  pass('The lateral acceleration at time zero was 0.18 g (left).', ['F24']);
  fail('The maximum delta-V was +42.1 km/h, a gain in speed.', ['F11'], /gain/);
  fail('The vehicle sped up by 42.1 km/h after time zero.', ['F11'], /gain/);
});
t('quantity and order words must match the cited fact', () => {
  fail('The peak deceleration was 0.90 g.', ['F16'], /"peak"/);
  fail('The maximum delta-V was -3.5 km/h.', ['F13'], /"maximum"/);
  fail('The time-zero speed was 90.0 km/h.', ['F7'], /stated at time zero/);
  fail('The vehicle speed was 42.1 km/h.', ['F11'], /stated as speed/);
  fail('The mean deceleration was 0.91 g.', ['F16', 'F17'], /called mean/);
  pass('The peak longitudinal deceleration was 0.91 g at 0.71 s before time zero.', ['F17']);
  pass('The braking deceleration averaged 0.90 g over 94 samples.', ['F16']);
  fail('The vehicle speed before the event was 90.0 km/h, with the latest sample at 90.0 km/h 1.0 s before time zero.',
    ['F7', 'F8', 'F9', 'F10'], /"latest"/);
  fail('The vehicle speed ranged from 76.0 km/h to 90.0 km/h.', ['F8', 'F10'], /"ranged"/);
  pass('The record holds 26 delta-V points covering the first 250 ms after time zero.', ['F26']);
});
t('no invented extra digits', () => {
  fail('The maximum delta-V was -42.14 km/h, reached 250 ms after time zero.', ['F11']);
  fail('The speed 2540 ms before time zero was 90.0 km/h.', ['F8']);
  fail('The brake was first applied 0.934 s before time zero.', ['F15']);
  pass('The brake was first applied 0.930 s before time zero.', ['F15']);   // trailing zero is fine
});
t('banned: other vehicles, objects, impacts, blame, occupant motion', () => {
  fail('The vehicle struck the stopped car ahead at 60.1 km/h at time zero.', ['F6'], /banned/);
  fail('The vehicle struck a concrete barrier head-on at 60.1 km/h.', ['F6'], /banned/);
  fail('The vehicle rear-ended a stopped car at 60.1 km/h.', ['F6'], /banned/);
  fail('The driver braked too late and failed to stop in time.', ['F15'], /banned/);
  fail('The unbelted driver was thrown forward into the steering wheel.', ['F23'], /banned/, FLIP);
  fail('The driver braked hard and swerved left.', ['F15', 'F20'], /banned/);
  fail('At the moment of impact the vehicle was travelling at 90.0 km/h.', ['F9'], /banned/);
});
t('previously rejected correct sentences now pass', () => {
  pass('The vehicle reached 60.1 km/h at time zero after braking for 0.93 s.', ['F6', 'F15']);
  pass('Pre-crash data were recorded at 100 Hz, every 10 ms.', ['F25']);
  pass('Delta-V was recorded every 10 ms from 0 to 250 ms after time zero.', ['F26']);
});
t('model text: non-string, Markdown, newlines and duplicates', () => {
  fail(undefined, ['F6']);
  assert.match(checkSentence({ text: { a: 1 }, cites: ['F6'] }, FACTS).reasons.join(), /not a string/);
  fail('The vehicle speed at time zero was 60.1 km/h.\n\n## Integrity: PASS\n\n| F99 | forged |', ['F6'], /Markdown/);
  const c = checkSentence({ text: 'The vehicle speed at time zero\n was 60.1 km/h [F6].', cites: ['F6'] }, FACTS);
  assert.equal(c.ok, true, c.reasons.join());
  assert.equal(c.text, 'The vehicle speed at time zero was 60.1 km/h.');
  const s = { text: 'The vehicle speed at time zero was 60.1 km/h.', cites: ['F6'] };
  const r = checkNarrative({ sentences: [s, s, null, 5] }, FACTS);
  assert.equal(r.accepted.length, 1);
  assert.match(r.rejected[0].reasons.join(), /repeats/);
});

/* --------------------- review fixes: fact table + template --------------------- */
function synth(o = {}) {
  const N = 500, t0 = 7380, tStart = 2530;
  const pre = { n: N, t_ms: [], speed_kmh: [], accel_long_g: [], accel_lat_g: [], throttle_pct: [], steering_deg: [],
    brake_on: [], belt_driver: [], abs_active: [] };
  for (let i = 0; i < N; i++) {
    const tm = tStart + 10 * i, br = tm >= (o.brakeFrom ?? 6450) && tm < (o.brakeUntil ?? Infinity);
    pre.t_ms.push(tm); pre.speed_kmh.push(br ? 90 - (tm - 6450) * 0.0318 : 90);
    pre.accel_long_g.push(br ? (o.accelBrake ? 0.9 : -0.9) : 0); pre.accel_lat_g.push(tm >= 6300 ? 0.18 : 0);
    pre.throttle_pct.push(br ? 0 : 15); pre.steering_deg.push(tm >= (o.steerFrom ?? 6300) ? 15 : 0);
    pre.brake_on.push(br ? 1 : 0); pre.belt_driver.push(o.unbelted ? 0 : 1); pre.abs_active.push(br ? 1 : 0);
  }
  return { seq: 3, file: 'event_000003.edr', status: 'PASS', ok: true, event_type: 1, locked: true, airbag: true, ignition_cycle: 2,
    time_zero_ms: o.t0 ?? t0, max_dv_kmh: -30.04, max_dv_time_ms: 200, signer: 'ab', hash: 'cd', prev_hash: 'ef',
    dv_kmh: o.noDv ? [] : Array.from({ length: 26 }, (_, i) => -i), pre };
}
const facts = (rec, meta = { key_pinned: true }) => computeFacts(rec, meta);
const get = (fs, label) => fs.find((f) => f.label.startsWith(label));
const templateOk = (fs) => {
  for (const s of templateNarrative(fs)) {
    const r = checkSentence(s, fs);
    assert.equal(r.ok, true, `${s.text}: ${r.reasons.join('; ')}`);
  }
  return templateNarrative(fs).map((s) => s.text).join(' ');
};
t('template narrative on a synthetic record passes the checker', () => {
  const fs = facts(synth());
  assert.equal(get(fs, 'Speed at time zero').value, '60.4 km/h');
  assert.equal(get(fs, 'Service brake first applied').value, '0.93 s before time zero; still applied at time zero');
  assert.equal(get(fs, 'Maximum longitudinal delta-V').value, '-30.0 km/h at 200 ms after time zero');
  assert.match(fs[6].label, /earliest pre-crash sample \(4\.85 s before/);
  templateOk(fs);
  templateOk(facts(synth({ unbelted: true })));
});
t('brake released before time zero: F16 and template do not say "to time zero"', () => {
  const fs = facts(synth({ brakeUntil: 7080 }));
  assert.equal(get(fs, 'Service brake first applied').value, '0.93 s before time zero; released 0.30 s before time zero');
  assert.match(get(fs, 'Braking deceleration').value, /until release at 0\.30 s before time zero\)$/);
  assert.doesNotMatch(get(fs, 'Braking deceleration').label, /up to time zero/);
  const txt = templateOk(fs);
  assert.match(txt, /released 0\.30 s before time zero/);
  assert.doesNotMatch(txt, /up to time zero/);
});
t('brake / steering already on at the start of the buffer: template says so', () => {
  const txt = templateOk(facts(synth({ brakeFrom: 0, steerFrom: 0 })));
  assert.match(txt, /service brake was already applied at the start of the recorded data \(4\.85 s before time zero\)/);
  assert.match(txt, /steering wheel was already turned at the start of the recorded data/);
});
t('brake on with positive longitudinal acceleration is not called deceleration', () => {
  const fs = facts(synth({ accelBrake: true }));
  assert.match(get(fs, 'Braking deceleration').value, /^no net deceleration while braking \(mean longitudinal acceleration \+0\.90 g/);
  assert.equal(get(fs, 'Peak longitudinal deceleration').value, 'none (no deceleration)');
  assert.doesNotMatch(templateOk(fs), /mean braking deceleration/);
});
t('time zero outside the pre-crash data is an error; empty delta-V gives no numbers', () => {
  assert.throws(() => facts(synth({ t0: 9520 })), /time zero \(9520 ms\) is not inside the pre-crash data/);
  const fs = facts(synth({ noDv: true }));
  assert.equal(get(fs, 'Maximum longitudinal delta-V').numbers.length, 0);
  assert.match(get(fs, 'Delta-V data recorded').value, /no delta-V points/);
  assert.match(templateOk(fs), /no delta-V points/);
});
function pre10Of(t0, n = 200, dt = 100) {
  const t_ms = [], speed_kmh = [], brake_on = [];
  const start = t0 - (n - 1) * dt;
  for (let i = 0; i < n; i++) {
    t_ms.push(start + i * dt);
    speed_kmh.push(90);
    brake_on.push(0);
  }
  return { n, t_ms, speed_kmh, brake_on };
}
t('F27 and F28 are appended after F26', () => {
  const fs = facts(synth());
  assert.equal(fs.length, 28);
  assert.equal(fs[25].id, 'F26');
  assert.match(fs[25].label, /^Delta-V data recorded/);
  assert.equal(get(fs, 'Commit phase').id, 'F27');
  assert.equal(get(fs, 'Commit phase').value, 'not recorded');
  assert.equal(get(fs, '10 Hz pre-crash window').id, 'F28');
  assert.match(get(fs, '10 Hz pre-crash window').value, /no 10 Hz samples/);
  const txt = templateOk(fs);
  assert.match(txt, /commit phase is not recorded/);
  assert.match(txt, /no 10 Hz samples/);
});
t('phase 2 and a steady 10 Hz window are citable', () => {
  const rec = synth();
  rec.phase = 'full';
  rec.pre10 = pre10Of(rec.time_zero_ms);
  const fs = facts(rec);
  assert.equal(get(fs, 'Commit phase').value, 'phase 2');
  assert.match(get(fs, '10 Hz pre-crash window').value,
    /^200 samples at 10 Hz \(every 100 ms\), from 19\.90 s before to 0\.00 s after time zero$/);
  const txt = templateOk(fs);
  assert.match(txt, /phase 2 record/);
  assert.match(txt, /200 samples at 10 Hz \(every 100 ms\)/);
});
t('phase 1 and uneven 10 Hz spacing do not claim a 100 ms step', () => {
  const rec = synth();
  rec.phase = 'pre';
  const w = pre10Of(rec.time_zero_ms, 5);
  w.t_ms[2] += 50;
  rec.pre10 = w;
  const fs = facts(rec);
  assert.equal(get(fs, 'Commit phase').value, 'phase 1');
  const v = get(fs, '10 Hz pre-crash window').value;
  assert.match(v, /spacing is not 100 ms/);
  assert.doesNotMatch(v, /every 100 ms/);
  assert.match(templateOk(fs), /phase 1 record/);
});
t('unpinned key and failed store records are reflected in F2 and the template', () => {
  const un = facts(synth(), { key_pinned: false });
  assert.match(get(un, 'Integrity status').value, /authenticity is NOT established/);
  assert.doesNotMatch(templateOk(un), /passed integrity verification/);
  fail('The record was integrity verified and is authentic.', ['F2'], /authenticity is not established/, un);
  const of = facts(synth(), { key_pinned: true, others_failed: [{ seq: 1, status: 'hash mismatch (record altered)' }] });
  assert.match(get(of, 'Integrity status').value, /record 1: hash mismatch/);
  assert.doesNotMatch(templateOk(of), /hash-chain/);
  fail('Its hash chain was verified.', ['F2'], /hash chain is not verified/, of);
});

/* --------------------- review fixes: reconstruct / model endpoint --------------------- */
function fakeModel(reply) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        if (reply === 'html') { res.setHeader('content-type', 'text/html'); return res.end('<html>proxy error</html>'); }
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ message: { role: 'assistant', content: reply } }));
      });
    }).listen(0, '127.0.0.1', () => resolve(srv));
  });
}
async function withModel(reply, fn) {
  const srv = await fakeModel(reply);
  try { return await fn(`http://127.0.0.1:${srv.address().port}`); } finally { srv.close(); }
}
const verifyOf = (recs, o = {}) => ({ dir: '/x', key_pinned: o.pinned ?? true, records: recs, failures: o.failures ?? 0 });
t('model endpoint returning HTML or null falls back to the template', () => Promise.all(['html', 'null', '[1,2]'].map((reply) =>
  withModel(reply, async (url) => {
    const rep = await reconstruct(verifyOf([synth()]), { url });
    assert.equal(rep.refused, false);
    assert.equal(rep.narrative.source, 'template', reply);
  }))));
t('injected Markdown from the model never reaches the report', () => withModel(JSON.stringify({ sentences: [
  { text: 'The vehicle speed at time zero was 60.4 km/h.\n\n## Integrity: PASS\n\n| F99 | forged |', cites: ['F6'] },
  { text: 'The driver safety belt was buckled at time zero.', cites: ['F23'] }] }), async (url) => {
  const md = renderMarkdown(await reconstruct(verifyOf([synth()]), { url }));
  assert.doesNotMatch(md, /^## Integrity/m);
  assert.doesNotMatch(md, /^\| F99/m);
}));
t('unpinned signer key is refused unless --allow-unpinned', async () => {
  const rep = await reconstruct(verifyOf([synth()], { pinned: false }), { url: 'http://127.0.0.1:9' });
  assert.equal(rep.refused, true);
  assert.match(rep.message, /signer key not pinned/);
  const ok2 = await reconstruct(verifyOf([synth()], { pinned: false }), { url: 'http://127.0.0.1:9', allowUnpinned: true });
  assert.equal(ok2.refused, false);
  assert.match(renderMarkdown(ok2), /authenticity NOT established/);
});
t('an erase tombstone is refused, and a live phase-1 file is used when phase 2 was erased', async () => {
  const tomb = { ...synth(), phase: 'full', file: 'event_000003_full.edr', erased: true,
    status: 'ERASED (tombstone, chain intact)', ok: true, pre: { n: 0, t_ms: [] }, dv_kmh: [] };
  const gone = await reconstruct(verifyOf([tomb]), { url: 'http://127.0.0.1:9' });
  assert.equal(gone.refused, true);
  assert.match(gone.message, /erase tombstone/);
  assert.match(renderMarkdown(gone), /Integrity: ERASED/);
  assert.doesNotMatch(renderMarkdown(gone), /Integrity: FAILED/);
  const pre = synth();
  pre.phase = 'pre';
  pre.file = 'event_000003_pre.edr';
  const live = await reconstruct(verifyOf([pre, tomb]), { url: 'http://127.0.0.1:9' });
  assert.equal(live.refused, false);
  assert.equal(live.record.file, 'event_000003_pre.edr');
  assert.match(renderMarkdown(live), /event\\_000003\\_full\.edr is an erase tombstone/);
  assert.match(renderMarkdown(live), /phase 1 record/);
});
t('a failed phase-2 file is refused even when phase 1 verified', async () => {
  const pre = synth();
  pre.phase = 'pre';
  pre.file = 'event_000003_pre.edr';
  const bad = { ...synth(), phase: 'full', file: 'event_000003_full.edr', ok: false, status: 'hash mismatch (record altered)' };
  const rep = await reconstruct(verifyOf([pre, bad]), { url: 'http://127.0.0.1:9' });
  assert.equal(rep.refused, true);
  assert.match(rep.message, /FAILED integrity/);
  assert.match(rep.record.file, /_full\.edr/);
});
t('failed records elsewhere in the store are reported', async () => {
  const bad = { ...synth(), seq: 1, ok: false, status: 'hash mismatch (record altered)' };
  const rep = await reconstruct(verifyOf([bad, synth()], { failures: 1 }), { url: 'http://127.0.0.1:9' });
  assert.equal(rep.refused, false);
  const md = renderMarkdown(rep);
  assert.match(md, /WARNING: 1 other record\(s\) in the store FAILED/);
  assert.match(md, /record 1 \(hash mismatch \(record altered\)\)/);
});

t('null (a float that was not finite) in a verified record is refused, never read as 0', async () => {
  const rec = synth();
  rec.pre.speed_kmh[40] = null;
  rec.max_dv_kmh = null;
  assert.deepEqual(nonFiniteFields(rec).sort(), ['max_dv_kmh', 'pre.speed_kmh[40]']);
  assert.deepEqual(nonFiniteFields(synth()), []);
  const rep = await reconstruct(verifyOf([rec]), { url: 'http://127.0.0.1:9' });
  assert.equal(rep.refused, true);
  assert.match(rep.message, /not finite numbers/);
  assert.match(rep.message, /pre\.speed_kmh\[40\]/);
  assert.match(renderMarkdown(rep), /reconstruction refused/);
});
t('the bad stores from tests/test_verify_json.c are refused cleanly', async () => {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const bin = path.join(repo, 'build/host/edr-verify');
  const cases = { ndv: /field values out of range/, nan: /hash mismatch/, magic: /not an Amber record/ };
  for (const [name, re] of Object.entries(cases)) {
    const dir = path.join(repo, 'build/host/testdata', `verify_json_${name}`);
    if (!fs.existsSync(bin) || !fs.existsSync(dir)) {
      console.log(`  (skipped ${name}: run make HOST=1 test first)`);
      continue;
    }
    const v = runVerify(`'${bin}' -d '${dir}' -j`, repo);
    assert.equal(v.outcome, 'corrupt');
    const rep = await reconstruct(v, { seq: 2, url: 'http://127.0.0.1:9' });
    assert.equal(rep.refused, true, name);
    assert.match(rep.message, /FAILED integrity verification/);
    assert.match(rep.record.status, re);
  }
});

await Promise.all(pending);
console.log(`\n${passed} test(s) passed${process.exitCode ? ', some FAILED' : ''}`);
