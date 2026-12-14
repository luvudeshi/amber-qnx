/* Physics for the 3D hall: every number it shows comes from here, from the
 * telemetry or the sealed record, with the formula next to it.
 * Pure functions, no DOM and no three.js, so node can test them.
 * SPDX-License-Identifier: Apache-2.0 */

export const G = 9.80665;          // m/s², AMBER_G (src/common/edr_types.h)
export const DT = 0.01;            // s, one delta-V sample
export const TRIGGER_KMH = 8;      // Part 563 trigger: 8 km/h within 150 ms
export const TRIGGER_N = 15;       // 150 ms of 10 ms increments
export const LOCK_KMH = 25;        // airbag threshold (simulated) and record lock
export const MASS_KG = 1500;       // ASSUMED: no mass is in the record or the simulator
export const FLAIL_M = 0.6;        // flail-space model: free travel of an unrestrained occupant
export const BRAKE_ASSUMED_G = 0.8;
const kms = (kmh) => kmh / 3.6;

/** Index of time zero in rec.pre (the last pre-crash sample at or before it). */
export function zeroIndex(rec) {
  const t = rec?.pre?.t_ms;
  if (!t || !t.length) return -1;
  let z = t.length - 1;
  while (z > 0 && t[z] > rec.time_zero_ms) z--;
  return z;
}

/** Linear interpolation into a 10 ms series at ms (clamped). */
export function at(series, ms) {
  if (!series || !series.length) return 0;
  const i = Math.min(Math.max(ms / 10, 0), series.length - 1);
  const a = Math.floor(i), b = Math.min(series.length - 1, a + 1);
  return series[a] + (series[b] - series[a]) * (i - a);
}

/**
 * Everything the slow-motion replay shows, from one sealed record.
 * dv: cumulative delta-V, km/h, every 10 ms from time zero (26 points in a complete record).
 */
export function crashPhysics(rec, mass = MASS_KG) {
  const dv = rec.dv_kmh || [];
  const n = dv.length;
  const z = zeroIndex(rec);
  const v0 = z >= 0 ? rec.pre.speed_kmh[z] : null;        // speed at time zero, record
  const out = { n, v0, dv, end: Math.max(0, n - 1) * 10 };  // a phase-1 record stops early: nothing past its last sample
  if (v0 == null || n < 2) return out;
  const v = dv.map((d) => v0 + d);                          // km/h, ground frame
  const a = dv.map((d, i) => (i ? kms(d - dv[i - 1]) / DT : 0)); // m/s², 10 ms averages
  const g = a.map((x) => x / G);
  let pk = 1;
  for (let i = 1; i < n; i++) if (Math.abs(g[i]) > Math.abs(g[pk])) pk = i;
  let imax = 0;
  for (let i = 0; i < n; i++) if (Math.abs(dv[i]) > Math.abs(dv[imax])) imax = i;
  const vMin = v0 + dv[imax];
  // car travel (ground frame, trapezoid) and unrestrained occupant travel relative to the car
  const s = [0], x = [0];
  for (let i = 1; i < n; i++) {
    s.push(s[i - 1] + 0.5 * (kms(v[i]) + kms(v[i - 1])) * DT);
    x.push(x[i - 1] + 0.5 * (-kms(dv[i]) - kms(dv[i - 1])) * DT);
  }
  let oiv = null;
  for (let i = 1; i < n; i++) {
    if (x[i] >= FLAIL_M) {
      const f = (FLAIL_M - x[i - 1]) / (x[i] - x[i - 1]);
      oiv = { ms: (i - 1 + f) * 10, ms_s: -kms(dv[i - 1] + f * (dv[i] - dv[i - 1])) };
      break;
    }
  }
  // end of event: first k >= 3 with |dv[k] - dv[k-2]| <= 0.8 km/h
  let eoe = null;
  for (let k = 3; k < n; k++) if (Math.abs(dv[k] - dv[k - 2]) <= 0.8) { eoe = k * 10; break; }
  // Part 563 trigger: rolling 150 ms sum of speed increments, the pre-crash
  // acceleration (100 Hz) up to time zero, then the pulse
  let trigger = null;
  const pa = rec.pre.accel_long_g || [];
  const inc = Array.from({ length: z + 1 }, (_, i) => (pa[i] ?? 0) * G * DT * 3.6).concat(dv.slice(1).map((d, i) => d - dv[i]));
  for (let k = z + 1; k < inc.length; k++) {
    let sum = 0;
    for (let j = Math.max(0, k - TRIGGER_N + 1); j <= k; j++) sum += inc[j];
    if (Math.abs(sum) >= TRIGGER_KMH) { trigger = (k - z) * 10; break; }
  }
  const ke = (vk) => 0.5 * kms(vk) ** 2;                    // J/kg
  const dKE = ke(v0) - ke(vMin);
  // airbag threshold: the record's own time to deploy, else the first |dv| >= 25 km/h
  let deploy = rec.time_to_deploy_ms ?? null;
  if (deploy == null && rec.airbag) { const i = dv.findIndex((d) => Math.abs(d) >= LOCK_KMH); deploy = i >= 0 ? i * 10 : null; }
  // illustration only: a movable obstacle under a perfectly plastic impact
  // takes the car's lost momentum, so M/m = |dv_max| / v_after
  const ratio = vMin > 0.5 ? Math.abs(dv[imax]) / vMin : null;
  const so = [0];
  for (let i = 1; i < n; i++) {
    const u = (d) => (ratio ? kms(Math.abs(d)) / ratio : 0);
    so.push(so[i - 1] + 0.5 * (u(dv[i]) + u(dv[i - 1])) * DT);
  }
  const crush = s.map((si, i) => si - so[i]);               // never shown as a number
  let cm = 0;
  const crushMono = crush.map((c) => (cm = Math.max(cm, c)));
  const belted = belt(rec);
  return Object.assign(out, {
    v, a, g, s, x, so, crushMono, belted, lamp: lampAt(rec),
    peakG: Math.abs(g[pk]), peakAt: [(pk - 1) * 10, pk * 10],
    imax, maxDv: dv[imax], maxDvMs: rec.max_dv_time_ms ?? imax * 10, vAfter: vMin,
    meanG: Math.abs(kms(dv[imax]) / (Math.max(imax, 1) * DT)) / G,
    dKE, drop: dKE / G, dKEkJ: (dKE * mass) / 1000,
    impulse: mass * kms(Math.abs(dv[imax])),
    meanForceKN: (mass * kms(Math.abs(dv[imax]))) / (Math.max(imax, 1) * DT) / 1000,
    peakForceKN: (mass * Math.abs(a[pk])) / 1000,
    oiv, eoe, trigger, deploy, airbag: !!rec.airbag, locked: !!rec.locked, ratio,
    occ: occupant(dv, belted),
  });
}

/** Belt and airbag lamp 1.0 s before time zero (Part 563 reports them there). */
export function belt(rec) {
  const p = rec?.pre; if (!p || !p.belt_driver) return null;
  const i = Math.max(0, zeroIndex(rec) - 100);
  return !!p.belt_driver[i];
}
export function lampAt(rec) {
  const p = rec?.pre; if (!p || !p.airbag_lamp) return null;
  const i = Math.max(0, zeroIndex(rec) - 100);
  return !!p.airbag_lamp[i];
}

/**
 * Occupant travel relative to the car (m, forward positive), 1 ms steps for 0..250 ms.
 * Unbelted: free flight until 0.6 m (flail space), then held at the dash.
 * Belted: free until 5 cm of slack is taken up, then a spring-damper belt
 * (natural frequency 30 rad/s, damping ratio 0.3). A model for the
 * illustration, not a measurement.
 */
export function occupant(dv, belted) {
  const out = new Float32Array(251);
  let x = 0, u = 0;
  const w = 30, zeta = 0.3, slack = 0.05;
  for (let ms = 0; ms <= 250; ms++) {
    out[ms] = x;
    const aCar = (kms(at(dv, ms + 1)) - kms(at(dv, ms))) / 0.001;   // m/s², negative while slowing
    let acc = -aCar;
    if (belted && x > slack) acc += -w * w * (x - slack) - 2 * zeta * w * u;
    u += acc * 0.001;
    x += u * 0.001;
    if (!belted && x >= FLAIL_M) { x = FLAIL_M; u = Math.min(u, 0); }
    if (x < -0.05) { x = -0.05; u = Math.max(u, 0); }
  }
  return out;
}

/* ---------------- live (telemetry) ---------------- */

/** Kinetic energy per kilogram, J/kg: ½v². */
export const energyPerKg = (vKmh) => 0.5 * kms(vKmh) ** 2;

/**
 * Distance to stop, m: v²/(2a). a is the measured deceleration while the brake is on
 * (and it decelerates by more than 0.1 g), else 0.8 g (assumed). brake defaults to
 * "on when it decelerates", for callers without the flag.
 */
export function stopping(vKmh, axG, brake = axG < -0.1) {
  const measured = !!brake && axG < -0.1;
  const aG = measured ? -axG : BRAKE_ASSUMED_G;
  return { d: kms(vKmh) ** 2 / (2 * aG * G), aG, measured };
}

/**
 * Speed change over the last 150 ms, km/h, estimated from 20 Hz telemetry:
 * the last three frames, each standing for 50 ms (Σ ax·g·0.05 s·3.6).
 * The recorder's own trigger sums 15 samples at 100 Hz; this only approximates it.
 */
export function dv150(axFrames) {
  let s = 0;
  for (const ax of axFrames.slice(-3)) s += ax * G * 0.05 * 3.6;
  return s;
}

/** Yaw rate, rad/s, from lateral acceleration in steady cornering: ψ' = ay·g / v. */
export function yawRate(ayG, vKmh) {
  const v = kms(vKmh);
  return v > 1.4 ? (ayG * G) / v : 0;
}

/* ---------------- vehicle dynamics (live; a linear single-track model) ----------------
 * None of these geometry numbers are in the record or the simulator: they are a typical
 * mid-size saloon, ASSUMED, and every value derived from them is shown as a model value. */
export const WHEELBASE_M = 2.7;      // ASSUMED
export const LF_M = 1.2;             // ASSUMED, front axle to centre of mass
export const LR_M = WHEELBASE_M - LF_M;
export const STEER_RATIO = 15;       // ASSUMED, steering wheel : road wheel
export const C_REAR_NPR = 120000;    // ASSUMED, rear axle cornering stiffness, N/rad
export const ROLL_DEG_PER_G = 4;     // ASSUMED roll gradient
export const PITCH_DEG_PER_G = 2;    // ASSUMED pitch (dive/squat) gradient
const R2D = 180 / Math.PI;

/** Road-wheel angle, degrees, from the steering-wheel angle: δ = δ_sw / 15 (assumed ratio). */
export const roadWheelDeg = (steerDeg) => (Number(steerDeg) || 0) / STEER_RATIO;

/** Yaw rate, degrees per second, from lateral g and speed (steady state): ψ′ = ay·g / v. */
export const yawRateDps = (ayG, vKmh) => yawRate(ayG, vKmh) * R2D;

/** Kinematic yaw rate, degrees per second, from the steering (no tyre slip): ψ′ = v·tan δ / L. */
export function yawRateSteerDps(steerDeg, vKmh) {
  const v = kms(vKmh);
  return v > 1.4 ? (v * Math.tan(roadWheelDeg(steerDeg) / R2D)) / WHEELBASE_M * R2D : 0;
}

/**
 * Body slip angle β, degrees: the angle between where the car points and where it goes.
 * Linear single-track model in steady state, from the measured lateral acceleration:
 *   β = ay·(l_r / v² − m·l_f / (C_r·L))
 * Below walking pace it is the kinematic value, β = atan(l_r·tan δ / L).
 */
export function slipAngle(ayG, vKmh, steerDeg = 0, mass = MASS_KG) {
  const v = kms(vKmh);
  if (v < 1.4) return Math.atan((LR_M * Math.tan(roadWheelDeg(steerDeg) / R2D)) / WHEELBASE_M) * R2D;
  const ay = (Number(ayG) || 0) * G;
  return ay * (LR_M / (v * v) - (mass * LF_M) / (C_REAR_NPR * WHEELBASE_M)) * R2D;
}

/**
 * Body attitude, degrees, from the measured accelerations and assumed gradients:
 * roll = 4°/g × ay (leans away from the turn), pitch = 2°/g × −ax (nose dips when braking;
 * positive pitch = nose down). Illustration, not measured.
 */
export function bodyAttitude(axG, ayG) {
  const ax = Math.max(-1.5, Math.min(1.5, Number(axG) || 0)), ay = Math.max(-1.5, Math.min(1.5, Number(ayG) || 0));
  return { rollDeg: ROLL_DEG_PER_G * ay, pitchDeg: -PITCH_DEG_PER_G * ax };
}

/** Combined acceleration, g, and the share of an assumed 1 g friction circle in use. */
export function gripUse(axG, ayG, muG = 1) {
  const g = Math.hypot(Number(axG) || 0, Number(ayG) || 0);
  return { g, frac: g / muG };
}
