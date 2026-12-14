#!/usr/bin/env node
/* The printable EDR report, rendered from real records: build/host/mkrecords
 * writes a store through the recorder code, build/host/edr-verify -j reads it,
 * and renderReport() must produce every section for a full record and for a
 * pre-only (incomplete) one, escape what it prints and show no timing.
 *   make HOST=1 && node host/dashboard/js/test-report.mjs
 * SPDX-License-Identifier: Apache-2.0 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { renderReport, fingerprintMatch, preCrashRows, deltaVRows, fmt, esc } from './edr-report.js';
import { pickRecord } from './records.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const BIN = path.join(REPO, 'build', 'host');
for (const b of ['mkrecords', 'edr-verify']) {
  if (!fs.existsSync(path.join(BIN, b))) { console.error(`test-report: ${path.join(BIN, b)} is missing; run make HOST=1 first`); process.exit(1); }
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'amber-report-'));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));

const verifyDir = (dir) => {
  let out;
  try { out = execFileSync(path.join(BIN, 'edr-verify'), ['-d', dir, '-j'], { encoding: 'utf8' }); }
  catch (e) { out = e.stdout; }                                 // exit 1 still prints the JSON
  return { ok: true, ...JSON.parse(out) };
};
const info = { tool: 'Amber dashboard test', ignition: { available: true, value: 7 }, retrieved: '2026-12-14T08:30:00.000Z' };
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/g, (e) => ({ '&lt;': '<', '&gt;': '>', '&amp;': '&', '&quot;': '"', '&#39;': "'" }[e] || ' ')).replace(/\s+/g, ' ');
const count = (s, re) => (s.match(re) || []).length;

/* Licence 4.6(i): no measured timing on the report, ever. */
function noTimings(html) {
  const t = text(html);
  assert.doesNotMatch(t, /commit/i, 'nothing about commits');
  assert.doesNotMatch(t, /\b\d+(\.\d+)?\s?(µs|us|usec|ns)\b/, 'no micro- or nanosecond values');
  assert.doesNotMatch(t, /sealed in \d|took \d|latency|elapsed/i);
  assert.doesNotMatch(t, /\b(NaN|undefined|null)\b/);
}

/* ---- full records ---- */
const full = path.join(tmp, 'full');
execFileSync(path.join(BIN, 'mkrecords'), [full, 'frontal', 'rear-end'], { stdio: 'ignore' });
const v = verifyDir(full);
assert.equal(v.outcome, 'full');
const r1 = pickRecord(v.records, 1);
assert.equal(r1.phase, 'full');
const html = renderReport({ verify: v, record: r1, info });
const t1 = text(html);
for (const s of ['Event data recorder report', 'Record 1, phase 2', 'Case number', 'Examiner', 'Retrieved 2026-12-14 08:30 UTC',
  'Ignition cycle at download 7', 'Signing key fingerprint', 'Expected fingerprint', 'System status at the event',
  'Ignition cycle, crash 1', 'Safety belt status, driver (at −1.0 s) Buckled', 'Frontal air bag warning lamp (at −1.0 s) Off',
  'Complete file recorded Yes', 'Locked against erase Yes', 'Air bag threshold reached (simulated) Yes',
  'Pre-crash data, −20 s to 0 s at 10 Hz', 'Speed, vehicle indicated', 'Accelerator pedal, % full', 'Service brake, on/off',
  'Delta-V, longitudinal, 0 to 250 ms', 'Data limitations', 'docs/part563-mapping.md', 'Verification',
  'Verified: the hashes, the hash chain and the signature hold', 'Full intact', 'build/host/edr-verify -d evidence -k expected.pub -K']) {
  assert.ok(t1.includes(s), `full report has "${s}"`);
}
assert.ok(!t1.includes('Incomplete event'));
assert.ok(t1.includes(`Maximum delta-V, longitudinal ${fmt(r1.max_dv_kmh, 0)} km/h`));
const pre = preCrashRows(r1);
assert.equal(pre.rows.length, r1.pre10.n, 'one row per 10 Hz sample');
assert.equal(pre.columns.length, 7, 'v3 readout: every element column');
assert.equal(pre.rows.at(-1).t, 0, 'the window ends at time zero');
assert.equal(count(html, /<tr class="zero">/g), 1);
assert.equal(deltaVRows(r1).length, 26);
assert.ok(html.includes('<svg class="dv-graph"'));
assert.equal(count(html, /<circle cx=/g), 26 + 1, '26 points and the maximum');
// both files of the event, with their hashes, in the verification table
for (const f of v.records.filter((x) => x.seq === 1)) {
  assert.ok(t1.includes(f.file));
  assert.ok(html.includes(f.hash.slice(0, 4) + ' ' + f.hash.slice(4, 8)));
  if (f.data_hash) assert.ok(html.includes(f.data_hash.slice(0, 4)));
}
assert.ok(html.includes(`data-signer="${r1.signer}"`));
noTimings(html);

// the rear-end crash: belt unbuckled, airbag lamp on (simulated fault), not locked
const r2 = pickRecord(v.records, 2);
const t2 = text(renderReport({ verify: v, record: r2, info }));
assert.ok(t2.includes('Safety belt status, driver (at −1.0 s) Unbuckled'));
assert.ok(t2.includes('Frontal air bag warning lamp (at −1.0 s) On'));
assert.ok(t2.includes('Locked against erase No'));
noTimings(renderReport({ verify: v, record: r2, info }));

/* ---- a pre-only (incomplete) event: power lost before phase 2 ---- */
const cut = path.join(tmp, 'cut');
fs.cpSync(full, cut, { recursive: true });
fs.chmodSync(cut, 0o755);
fs.rmSync(path.join(cut, 'event_000002_full.edr'), { force: true });
const vc = verifyDir(cut);
assert.equal(vc.outcome, 'pre-only');
const rp = pickRecord(vc.records, 2);
assert.equal(rp.phase, 'pre');
const hp = renderReport({ verify: vc, record: rp, info: { ignition: { available: false, error: 'no ignition count' } } });
const tp = text(hp);
for (const s of ['Record 2, phase 1', 'Incomplete event: kept as evidence', 'Complete file recorded No',
  'an incomplete event can’t be erased', 'Phase-1 intact', 'Ignition cycle at download Not available (no ignition count)',
  'This phase 1 file holds the']) {
  assert.ok(tp.includes(s), `pre-only report has "${s}"`);
}
assert.ok(deltaVRows(rp).length < 26);
assert.ok(preCrashRows(rp).rows.length > 0);
noTimings(hp);
// the phase-1 file of event 1 still has its full record beside it
const r1pre = pickRecord(vc.records, 'event_000001_pre.edr');
assert.ok(text(renderReport({ verify: vc, record: r1pre, info })).includes('Phase 1 file of an event whose full record is also stored (event_000001_full.edr)'));

/* ---- null in series, an older readout, and hostile names ---- */
const nulled = JSON.parse(JSON.stringify(r1));
nulled.pre10.speed_kmh[3] = null;
nulled.dv_kmh[5] = null;
nulled.max_dv_kmh = null;
nulled.file = 'event_<img src=x onerror=alert(1)>.edr';
const hn = renderReport({ verify: { ...v, records: [nulled] }, record: nulled, info });
assert.ok(!hn.includes('<img'), 'names are escaped');
assert.ok(hn.includes('&lt;img'));
assert.equal(preCrashRows(nulled).rows[3].cells[0], '–');
noTimings(hn);
const old = JSON.parse(JSON.stringify(r1));
for (const k of ['complete_file', 'time_to_deploy_ms', 'data_hash']) delete old[k];
delete old.pre.airbag_lamp;
old.pre10 = { n: old.pre10.n, t_ms: old.pre10.t_ms, speed_kmh: old.pre10.speed_kmh, brake_on: old.pre10.brake_on };
const to = text(renderReport({ verify: { ...v, records: [old] }, record: old, info }));
assert.ok(to.includes('Complete file recorded Yes (from the file’s phase)'));
assert.ok(to.includes('Frontal air bag warning lamp Not in this readout'));
assert.ok(to.includes('This readout has only speed, vehicle indicated, service brake, on/off'));
assert.equal(preCrashRows(old).columns.length, 2);
const erased = { ...r1, erased: true, ok: true, status: 'ERASED' };
const te = text(renderReport({ verify: v, record: erased, info }));
assert.ok(te.includes('Erased: the vehicle data was removed and the hash chain kept'));
assert.ok(!te.includes('Pre-crash data'));

/* ---- helpers ---- */
assert.equal(fingerprintMatch('', r1.signer), 'empty');
assert.equal(fingerprintMatch('abcd', r1.signer), 'invalid');
assert.equal(fingerprintMatch(r1.signer.toUpperCase().replace(/(.{4})/g, '$1 '), r1.signer), 'match');
assert.equal(fingerprintMatch('0'.repeat(64), r1.signer), 'mismatch');
assert.equal(fmt(-0.2, 0), '0');
assert.equal(fmt(-37.75, 0), '−38');
assert.equal(fmt(null), '–');
assert.equal(esc('<a href="x">'), '&lt;a href=&quot;x&quot;&gt;');
console.log('ok  report');
