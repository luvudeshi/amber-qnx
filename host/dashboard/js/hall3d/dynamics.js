/* Vehicle dynamics for the 3D hall: body attitude on its springs and a
 * linear bicycle model. Pure maths, no three.js or DOM.
 *
 * Measured (telemetry): speed, steering-wheel angle, longitudinal and lateral
 * acceleration, and the yaw rate when the sample carries one.
 * Derived by stated formula: yaw rate r = a_y / v when no yaw rate is sent;
 * body slip angle from the steady-state bicycle model (below).
 * Illustration (not measured): body pitch, roll and heave. They come from
 * the measured g through an assumed suspension (gains and frequencies in DYN, the same assumed gradients as physics.js).
 * SPDX-License-Identifier: Apache-2.0 */

export const G = 9.80665;

/** Assumed vehicle (mid-size saloon) and suspension. */
export const DYN = {
  mass: 1500,          // kg (assumed, as physics.js)
  lf: 1.2, lr: 1.5,    // m, centre of gravity to front and rear axle
  cR: 120000,          // N/rad, rear axle cornering stiffness (assumed)
  ratio: 15,           // steering-wheel degrees per road-wheel degree
  pitchPerG: 2.0,      // deg of nose dive per g of braking
  rollPerG: 4.0,       // deg of body roll per g of lateral acceleration
  fPitch: 1.35,        // Hz, pitch natural frequency
  fRoll: 1.55,         // Hz, roll natural frequency
  fHeave: 1.25,        // Hz
  zeta: 0.3,           // damping ratio (a little overshoot when the brake comes off)
};
const DEG = Math.PI / 180;

/** Body attitude on its springs: second-order spring-damper per axis. */
export class Body {
  constructor() { this.reset(); }
  reset() { this.p = 0; this.pv = 0; this.r = 0; this.rv = 0; this.h = 0; this.hv = 0; }
  /**
   * Advance by dt (s). ax, ay in g (+ax forward, +ay left). Returns radians:
   * pitch (+ = nose down) and roll (+ = lean right, i.e. away from a left turn), heave in m.
   */
  step(dt, ax, ay) {
    const pT = -ax * DYN.pitchPerG * DEG, rT = ay * DYN.rollPerG * DEG;
    const wp = 2 * Math.PI * DYN.fPitch, wr = 2 * Math.PI * DYN.fRoll, wh = 2 * Math.PI * DYN.fHeave, z = DYN.zeta;
    const n = Math.max(1, Math.ceil(dt / (1 / 240)));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      this.pv += (wp * wp * (pT - this.p) - 2 * z * wp * this.pv) * h; this.p += this.pv * h;
      this.rv += (wr * wr * (rT - this.r) - 2 * z * wr * this.rv) * h; this.r += this.rv * h;
      this.hv += (wh * wh * (0 - this.h) - 2 * z * wh * this.hv) * h; this.h += this.hv * h;
    }
    // never let a hitch blow it up
    if (!Number.isFinite(this.p + this.r + this.h)) this.reset();
    this.p = Math.max(-0.12, Math.min(0.12, this.p));
    this.r = Math.max(-0.14, Math.min(0.14, this.r));
    this.h = Math.max(-0.08, Math.min(0.08, this.h));
    return { pitch: this.p, roll: this.r, heave: this.h };
  }
  /** A kick (a pothole edge): rates in rad/s and m/s. */
  impulse(dPitch, dRoll, dHeave) { this.pv += dPitch; this.rv += dRoll; this.hv += dHeave; }
}

/** Road-wheel angle (rad) from the steering-wheel angle (deg). */
export const roadWheel = (steerDeg) => (steerDeg || 0) / DYN.ratio * DEG;

/**
 * Yaw rate, rad/s. The measured one when the sample has it (yaw_rate_dps),
 * else from the lateral acceleration r = a_y / v (steady turn), else kinematic
 * from the steering r = v·δ / L. v in km/h, ay in g.
 */
export function yawRateOf(m, vKmh) {
  const yd = m?.yaw_rate_dps ?? m?.yaw_rate;
  if (Number.isFinite(yd)) return { r: yd * DEG, src: 'measured' };
  const v = Math.max(0, vKmh || 0) / 3.6;
  if (v < 1) return { r: 0, src: 'formula' };
  if (Number.isFinite(m?.ay)) return { r: m.ay * G / v, src: 'formula' };
  return { r: v * roadWheel(m?.steer) / (DYN.lf + DYN.lr), src: 'formula' };
}

/**
 * Body slip angle (rad), steady-state linear bicycle model:
 *   β = (l_r / L)·δ − (m·l_f / (L·C_r))·a_y
 * δ road-wheel angle, a_y in m/s². Positive β: the car points left of its path.
 */
export function slipAngle(steerDeg, ayG) {
  const L = DYN.lf + DYN.lr;
  const b = (DYN.lr / L) * roadWheel(steerDeg) - (DYN.mass * DYN.lf / (L * DYN.cR)) * (ayG || 0) * G;
  return Math.max(-0.35, Math.min(0.35, b));
}

/**
 * After the record ends (the car has stopped against the obstacle) the car
 * rebounds a little and settles. Illustration: a decaying return of
 * `back` metres over about a second. t in s after the end of the record.
 */
export function rebound(t, back = 0.18) {
  if (!(t > 0)) return 0;
  return back * (1 - Math.exp(-t * 4)) * (1 - 0.25 * Math.exp(-t * 2) * Math.cos(t * 9));
}
