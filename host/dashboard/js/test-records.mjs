#!/usr/bin/env node
/* Shelf selection when one event has a phase-1 file and a phase-2 file.
 *   node host/dashboard/js/test-records.mjs
 * SPDX-License-Identifier: Apache-2.0 */
import assert from 'node:assert/strict';
import { pickRecord, recordKey, phaseLabel, pre10Series, isErased, isNum, completeFile, eventFiles, incompleteEvent, atMinusOne, zeroAt, finitePoints, tickCounts } from './records.js';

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

/* record format v3 keys and null in series (edr-verify prints null for a non-finite value) */
assert.equal(isNum(1.5), true);
assert.equal(isNum(null), false);
assert.equal(isNum(NaN), false);
assert.deepEqual(completeFile({ phase: 'pre', complete_file: true }), { value: true, from: 'record' });
assert.deepEqual(completeFile({ phase: 'full' }), { value: true, from: 'phase' });
assert.deepEqual(completeFile({ phase: 'pre' }), { value: false, from: 'phase' });
assert.equal(completeFile({}), null);
assert.deepEqual(eventFiles([full, pre, only], 4), [pre, full]);
assert.equal(incompleteEvent(only, list), true);
assert.equal(incompleteEvent(pre, list), false);
assert.equal(incompleteEvent(full, list), false);
const p500 = { n: 500, t_ms: [], belt_driver: [], airbag_lamp: [] };
for (let i = 0; i < 500; i++) { p500.t_ms.push(t0 - (499 - i) * 10); p500.belt_driver.push(i < 400 ? 0 : 1); p500.airbag_lamp.push(i === 399 ? 1 : 0); }
assert.deepEqual(atMinusOne({ pre: p500 }, 'belt_driver'), { value: 0, at: '-1.0 s' });
assert.deepEqual(atMinusOne({ pre: p500 }, 'airbag_lamp'), { value: 1, at: '-1.0 s' });
assert.deepEqual(atMinusOne({ airbag_lamp: true, pre: p500 }, 'airbag_lamp'), { value: true, at: 'record' });
assert.equal(atMinusOne({ pre: { n: 3, t_ms: [1, 2, 3] } }, 'airbag_lamp'), null);
assert.equal(atMinusOne(null, 'belt_driver'), null);
assert.equal(zeroAt({ time_zero_ms: t0, pre: p500 }), 499);
assert.equal(zeroAt({ time_zero_ms: t0 - 20, pre: p500 }), 497);
assert.equal(zeroAt({}), -1);
assert.deepEqual(finitePoints([0, 10, 20, 30], [0, null, -3, NaN], ['a', 'b', 'c', 'd']), [[0, 20], [0, -3], ['a', 'c']]);
const gappy = { time_zero_ms: t0, pre10: { n, t_ms, speed_kmh: speed_kmh.map((v, i) => (i === 10 ? null : v)), brake_on } };
const gs = pre10Series(gappy);
assert.equal(gs.xs.length, n - 1);
assert.ok(gs.ys.every(isNum));
assert.equal(pre10Series({ time_zero_ms: t0, pre10: { n: 2, t_ms: [1, 2], speed_kmh: [null, null] } }), null);
assert.deepEqual(tickCounts({ ticks_total: 1000, ticks_late: 2, ticks_missed: 1 }), { total: 1000, late: 3, onTime: 997 });
assert.deepEqual(tickCounts({ ticks_total: 10 }), { total: 10, late: 0, onTime: 10 });
assert.equal(tickCounts({ events: 1 }), null);
assert.equal(tickCounts(null), null);
console.log('ok  records');
