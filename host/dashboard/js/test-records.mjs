#!/usr/bin/env node
/* Shelf selection when one event has a phase-1 file and a phase-2 file.
 *   node host/dashboard/js/test-records.mjs
 * SPDX-License-Identifier: Apache-2.0 */
import assert from 'node:assert/strict';
import { pickRecord, recordKey, phaseLabel, pre10Series, isErased } from './records.js';

const pre = { seq: 4, phase: 'pre', file: 'event_000004_pre.edr' };
const full = { seq: 4, phase: 'full', file: 'event_000004_full.edr' };
const only = { seq: 5, phase: 'pre', file: 'event_000005_pre.edr' };
const list = [pre, full, only];

assert.equal(recordKey(pre), 'event_000004_pre.edr');
assert.equal(recordKey({ seq: 2, phase: 'pre' }), '2:pre');
assert.equal(phaseLabel(pre), 'phase 1');
assert.equal(phaseLabel(full), 'phase 2');
assert.equal(phaseLabel({ seq: 1 }), '');
assert.equal(pickRecord(list, 'event_000004_pre.edr'), pre);
assert.equal(pickRecord(list, '4:full'), full);
assert.equal(pickRecord(list, 4), full);
assert.equal(pickRecord(list, '4'), full);
assert.equal(pickRecord(list, 5), only);
assert.equal(pickRecord(list, 9), null);
assert.equal(pickRecord([], 1), null);

const t0 = 20000;
const n = 200;
const t_ms = [], speed_kmh = [], brake_on = [];
for (let i = 0; i < n; i++) {
  t_ms.push(t0 - (n - 1 - i) * 100);
  speed_kmh.push(i < 50 ? 80 : 40);
  brake_on.push(i >= 150 ? 1 : 0);
}
const series = pre10Series({ time_zero_ms: t0, pre10: { n, t_ms, speed_kmh, brake_on } });
assert.ok(Math.abs(series.xs[0] + 19.9) < 1e-9);
assert.equal(series.xs[199], 0);
assert.deepEqual(series.x, [series.xs[0], 0]);
assert.ok(series.ticks.includes(-15) && series.ticks.at(-1) === 0);
assert.equal(series.brake[149], 0);
assert.equal(series.brake[150], 1);
assert.equal(series.ys[0], 80);
assert.equal(series.ys[50], 40);
const atMinus10 = series.rows.find((row) => Math.abs(row.t + 10) < 1e-9);
assert.ok(atMinus10);
assert.equal(atMinus10.speed, 40);
assert.equal(atMinus10.brake, 0);
assert.equal(pre10Series({ time_zero_ms: t0, pre10: { n: 0, t_ms: [], speed_kmh: [] } }), null);
assert.equal(pre10Series({}), null);
assert.equal(pre10Series(null), null);
assert.equal(isErased({ erased: true, ok: true }), true);
assert.equal(isErased({ ok: true }), false);
assert.equal(pre10Series({ erased: true, time_zero_ms: t0, pre10: { n, t_ms, speed_kmh, brake_on } }).xs.length, n);
console.log('ok  records');
