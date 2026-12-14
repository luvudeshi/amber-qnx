#!/usr/bin/env node
/* Physics shown by the 3D hall: formulas checked on a synthetic record.
 * Imports only hall3d/physics.js (pure, no three.js, no DOM).
 *   node host/dashboard/js/test-physics.mjs
 * SPDX-License-Identifier: Apache-2.0 */
import assert from 'node:assert/strict';
import {
  G, MASS_KG, crashPhysics, at, zeroIndex, belt, occupant, energyPerKg, stopping, dv150, yawRate,
} from './hall3d/physics.js';

const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg}: ${a} vs ${b}`);

// a 60 km/h car, a linear 40 km/h speed change over 100 ms, then steady (26 samples, 10 ms apart)
const dv = Array.from({ length: 26 }, (_, i) => -40 * Math.min(i, 10) / 10);
const pre = { t_ms: [], speed_kmh: [], belt_driver: [], airbag_lamp: [] };
for (let i = 0; i <= 500; i++) { pre.t_ms.push(i * 10); pre.speed_kmh.push(60); pre.belt_driver.push(1); pre.airbag_lamp.push(0); }
const rec = { time_zero_ms: 5000, pre, dv_kmh: dv, airbag: true, phase: 'full' };

assert.equal(zeroIndex(rec), 500);
assert.equal(at([0, 10, 20], 15), 15);
assert.equal(at([0, 10, 20], 999), 20);           // clamped to the last sample
assert.equal(belt(rec), true);

const P = crashPhysics(rec);
assert.equal(P.v0, 60);
assert.equal(P.end, 250);
near(P.peakG, (40 / 3.6) / 0.1 / G, 1e-9, 'peak g is the delta-V slope');
assert.equal(P.maxDv, -40);
assert.equal(P.vAfter, 20);
near(P.dKE, 0.5 * ((60 / 3.6) ** 2 - (20 / 3.6) ** 2), 1e-9, '½(v0² − v²)');
near(P.s[10], ((60 + 20) / 2 / 3.6) * 0.1, 1e-9, 'travel is ∫v dt');
assert.equal(P.belted, true);
// crush only grows, and is never larger than the car's own travel
for (let i = 1; i < P.n; i++) assert.ok(P.crushMono[i] >= P.crushMono[i - 1]);
assert.ok(P.crushMono[P.n - 1] <= P.s[P.n - 1] + 1e-9);
// the trigger: 8 km/h inside 150 ms -> 4 km/h per 10 ms crosses at the second increment
assert.equal(P.trigger, 20);
// a phase-1 record stops early and says so
const short = crashPhysics({ ...rec, dv_kmh: dv.slice(0, 5), phase: 'trigger' });
assert.equal(short.end, 40);

// occupant: belted is held, unbelted reaches the flail space
const held = occupant(dv, true), free = occupant(dv, false);
assert.equal(held.length, 251);
assert.ok(Math.max(...held) < 0.3);
assert.ok(Math.max(...free) >= 0.6 - 1e-6);

// live formulas
near(energyPerKg(36), 50, 1e-9, '½v² at 10 m/s');
const st = stopping(72, 0);
assert.equal(st.measured, false);
near(st.d, 400 / (2 * 0.8 * G), 1e-9, 'v²/2a at the assumed 0.8 g');
assert.equal(stopping(72, -0.5).measured, true);
assert.equal(stopping(72, -0.5, true).measured, true);
assert.equal(stopping(72, -0.11, false).measured, false);   // a pothole jolt or engine braking is not the brakes
assert.equal(stopping(72, -0.11, false).aG, 0.8);
near(dv150([0, -1, -1, -1]), -3 * G * 0.05 * 3.6, 1e-9, 'three 50 ms frames');
assert.equal(yawRate(0.5, 1), 0);
near(yawRate(0.5, 36), 0.5 * G / 10, 1e-9, 'ψ′ = ay·g/v');
assert.equal(MASS_KG, 1500);

console.log('ok  physics');
