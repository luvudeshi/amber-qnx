#!/usr/bin/env node
/* Shelf selection when one event has a phase-1 file and a phase-2 file.
 *   node host/dashboard/js/test-records.mjs
 * SPDX-License-Identifier: Apache-2.0 */
import assert from 'node:assert/strict';
import { pickRecord, recordKey, phaseLabel } from './records.js';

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
console.log('ok  records');
