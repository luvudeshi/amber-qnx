/* The test hall scene: gridded wall, track, the test car with its dummy and
 * calibration targets, barrier / struck car / pothole. Pure drawing, used by
 * the live hall and for the frozen frames on the shelf.
 * SPDX-License-Identifier: Apache-2.0 */
import { drawTarget, clamp, FONT_NUM, rng } from './util.js';

export const CAR_M = 4.6;           // car length, m
export const WHEEL_R_M = 0.31;
const WB_U = [0.19, 0.79];          // wheel centres, fraction of length
const INK = '#24272C';

export function layout(W, H) {
  const mobile = W < 760;
  const pxm = mobile ? (W * 0.5) / CAR_M : Math.min(W * 0.3, H * 0.74) / CAR_M;
  return {
    W, H, pxm, mobile,
    L: CAR_M * pxm,
    rear: mobile ? W * 0.14 : W * 0.385,
    gy: Math.round(H * (mobile ? 0.83 : 0.8)),
    floorTop: Math.round(H * (mobile ? 0.68 : 0.665)),
  };
}

/* ------------------------------------------------------------------ */
export function drawScene(g, Lay, S) {
  const { W, H, pxm, gy, floorTop } = Lay;
  drawWall(g, Lay, S);
  // floor
  g.fillStyle = '#C8C9C3';
  g.fillRect(0, floorTop, W, H - floorTop);
  g.fillStyle = '#A8AAA4';
  g.fillRect(0, floorTop, W, 3);
  const fg = g.createLinearGradient(0, floorTop, 0, floorTop + 0.5 * pxm);
  fg.addColorStop(0, 'rgba(36,39,44,.14)'); fg.addColorStop(1, 'rgba(36,39,44,0)');
  g.fillStyle = fg;
  g.fillRect(0, floorTop + 3, W, 0.5 * pxm);
  // near-floor lane paint: closer to the camera, so it moves faster than the car plane
  const laneY = gy + (H - gy) * 0.52;
  g.fillStyle = '#EDEEEA';
  const dash = 3 * pxm, gap = 4.5 * pxm, per = dash + gap;
  const off = ((S.floorOff * 1.18) % per + per) % per;
  for (let x = -off; x < W + per; x += per) g.fillRect(x, laneY, dash, Math.max(2, pxm * 0.05));
  // distance ruler on the car plane
  g.fillStyle = '#7D8188';
  g.font = `600 13px ${FONT_NUM}`;
  g.textAlign = 'center';
  g.textBaseline = 'top';
  // S.dist is the world position (m) of the car's rear; metre m sits at carX + (m - dist) * pxm
  const m0 = Math.floor(S.dist - S.carX / pxm) - 1, m1 = Math.ceil(S.dist + (W - S.carX) / pxm) + 1;
  for (let m = m0; m <= m1; m++) {
    const x = S.carX + (m - S.dist) * pxm;
    const big = m % 5 === 0;
    g.fillRect(Math.round(x), gy + 5, 1.5, big ? 12 : 6);
    if (big && x > 0 && x < W) g.fillText(`${m} m`, x, gy + 20);
  }
  if (S.pothole != null) drawPothole(g, Lay, S.pothole);
  // speed streaks: the air in front of the wall
  if (S.blur > 0.02) {
    const r = rng(7);
    g.fillStyle = INK;
    for (let i = 0; i < 18; i++) {
      const y = gy - (0.12 + r() * 1.5) * pxm;
      const len = (0.8 + r() * 2.4) * pxm * (0.4 + S.blur);
      const span = W + 600;
      const x = (((r() * span - S.floorOff * 1.35) % span) + span) % span - 300;
      g.globalAlpha = S.blur * (0.06 + r() * 0.1);
      g.fillRect(x, y, len, 1);
    }
    g.globalAlpha = 1;
  }
  // obstacle behind the car (struck car), then the car, then the barrier in front
  const ob = S.obstacle;
  if (ob && ob.kind === 'car') drawCar(g, ob.face - S.crumple * 0.55 * 0.08 * Lay.L * 0.9, gy, Lay.L, { body: '#A9AFB7', empty: true, wheelAng: S.wheelAng * 0.0, crumpleRear: S.crumple * 0.55, brake: false, targets: false });
  drawShadow(g, S.carX, gy, Lay.L * (1 - 0.12 * S.crumple));
  drawCar(g, S.carX, gy - S.bounce, Lay.L, S);
  if (ob && ob.kind === 'barrier') drawBarrier(g, Lay, ob.face, S.crumple);
}

function drawWall(g, Lay, S) {
  const { W, pxm, floorTop } = Lay;
  g.fillStyle = '#E4E5E1';
  g.fillRect(0, 0, W, floorTop);
  const par = 0.55;
  const off = S.floorOff * par;
  // motion blur: a line that moves d px per frame is smeared d px wide
  const smear = Math.max(1, S.pxPerFrame * par);
  const a = Math.min(1, 1.5 / smear);
  // minor 10 cm grid
  const minor = pxm * 0.1;
  if (minor >= 5) {
    g.fillStyle = '#D6D8D2';
    g.globalAlpha = a;
    const o = ((off % minor) + minor) % minor;
    for (let x = -o; x < W; x += minor) g.fillRect(x, 0, smear, floorTop);
    g.globalAlpha = 1;
    for (let y = floorTop - minor; y > 0; y -= minor) g.fillRect(0, Math.round(y), W, 1);
  }
  // 50 cm and 1 m lines
  g.fillStyle = '#C5C7C1';
  const major = pxm * 0.5;
  const o2 = ((off % major) + major) % major;
  g.globalAlpha = a;
  for (let x = -o2, k = 0; x < W + major; x += major, k++) {
    const wm = Math.round((x + off) / major);
    g.fillRect(x, 0, wm % 2 === 0 ? smear + 0.6 : smear, floorTop);
  }
  g.globalAlpha = 1;
  for (let y = floorTop - major, k = 1; y > 0; y -= major, k++) g.fillRect(0, Math.round(y), W, k % 2 === 0 ? 1.6 : 1);
  // the hall lights: brighter where the car runs, falling off toward the ceiling
  const lg = g.createLinearGradient(0, 0, 0, floorTop);
  lg.addColorStop(0, 'rgba(36,39,44,.10)');
  lg.addColorStop(0.45, 'rgba(36,39,44,0)');
  lg.addColorStop(1, 'rgba(255,255,255,.18)');
  g.fillStyle = lg;
  g.fillRect(0, 0, W, floorTop);
  // photo targets on the wall every 16 m (wall-space)
  const per = 16 * pxm;
  const ox = ((off % per) + per) % per;
  for (let x = -ox + per * 0.35; x < W + per && !S.camera; x += per) {
    drawTarget(g, x, floorTop - 1.9 * pxm, 0.17 * pxm, 0, S.pxPerFrame > 6 ? 0.55 : 1);
  }
}

function drawShadow(g, x, gy, L) {
  const grd = g.createRadialGradient(0, 0, 0, 0, 0, 1);
  grd.addColorStop(0, 'rgba(36,39,44,.32)');
  grd.addColorStop(1, 'rgba(36,39,44,0)');
  g.save();
  g.translate(x + L * 0.5, gy + 1);
  g.scale(L * 0.56, L * 0.03);
  g.fillStyle = grd;
  g.beginPath(); g.arc(0, 0, 1, 0, Math.PI * 2); g.fill();
  g.restore();
}

function drawPothole(g, Lay, x) {
  const { gy, pxm } = Lay;
  g.save();
  g.fillStyle = '#5E6167';
  g.beginPath(); g.ellipse(x, gy + 3, 0.38 * pxm, Math.max(3, 0.06 * pxm), 0, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#393C41';
  g.beginPath(); g.ellipse(x + 2, gy + 4, 0.3 * pxm, Math.max(2, 0.04 * pxm), 0, 0, Math.PI * 2); g.fill();
  g.restore();
}

function drawBarrier(g, Lay, face, c) {
  const { W, gy, pxm } = Lay;
  const crush = c * 0.3 * pxm;
  const hcW = 0.62 * pxm;
  const blockX = face + hcW;
  const bh = 1.3 * pxm;
  // the steel-faced block
  g.fillStyle = '#7B8087';
  g.fillRect(blockX, gy - bh, W - blockX + 20, bh);
  g.fillStyle = '#90959C';
  g.fillRect(blockX, gy - bh, W - blockX + 20, 0.07 * pxm);
  g.fillStyle = '#6A6F76';
  for (let x = blockX + 0.9 * pxm; x < W; x += 0.9 * pxm) g.fillRect(x, gy - bh + 0.07 * pxm, 1.5, bh - 0.07 * pxm);
  g.strokeStyle = INK; g.lineWidth = 2;
  g.strokeRect(blockX + 1, gy - bh + 1, W - blockX + 20, bh - 1);
  drawTarget(g, blockX + 0.55 * pxm, gy - bh + 0.42 * pxm, 0.19 * pxm);
  // deformable aluminium honeycomb at bumper height
  const top = gy - 0.92 * pxm, bot = gy - 0.22 * pxm;
  const left = face + crush;
  g.fillStyle = '#DCDEDB';
  g.fillRect(left, top, blockX - left, bot - top);
  g.save();
  g.beginPath(); g.rect(left, top, blockX - left, bot - top); g.clip();
  g.strokeStyle = '#A3A7AB'; g.lineWidth = 1;
  const s = Math.max(6, 0.1 * pxm);
  for (let y = top, row = 0; y < bot + s; y += s * 0.87, row++) {
    for (let x = left - s + (row % 2) * s * 0.5; x < blockX + s; x += s) hex(g, x, y, s * 0.5, 1 + c * 0.8);
  }
  g.restore();
  g.strokeStyle = INK; g.lineWidth = 1.5;
  g.strokeRect(left + 0.75, top + 0.75, blockX - left - 0.75, bot - top - 1.5);
}
function hex(g, x, y, r, squash) {
  g.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = Math.PI / 6 + (i * Math.PI) / 3;
    const px = x + (Math.cos(a) * r) / squash, py = y + Math.sin(a) * r;
    i ? g.lineTo(px, py) : g.moveTo(px, py);
  }
  g.closePath(); g.stroke();
}

/* ------------------------------------------------------------------ */
/* the car                                                             */
/* ------------------------------------------------------------------ */
const UPPER = [
  [0.012, 0.082], [0.0, 0.112], [0.004, 0.168], [0.03, 0.203], [0.12, 0.21], [0.214, 0.215, 0],
  [0.272, 0.262], [0.33, 0.306], [0.4, 0.319], [0.5, 0.319], [0.566, 0.307], [0.624, 0.262],
  [0.672, 0.227], [0.78, 0.213, 1], [0.885, 0.2, 1], [0.958, 0.184], [0.994, 0.153], [1.0, 0.11], [0.99, 0.08],
];
const GLASS = [[0.305, 0.219], [0.352, 0.29], [0.405, 0.305], [0.535, 0.305], [0.588, 0.27], [0.642, 0.226]];

/**
 * opts: { body, empty, crumple (front, 0..1), crumpleRear, brake, absGlow, belt, airbag, lurch,
 *         wheelAng, wheelDelta, targets }
 */
export function drawCar(g, x, gy, L, o) {
  const c = o.crumple || 0;
  const cr = o.crumpleRear || 0;
  const cu = (u) => {
    let v = u;
    if (u > 0.6) v -= c * 0.13 * Math.pow((u - 0.6) / 0.4, 1.25);
    if (u < 0.3) v += cr * 0.08 * Math.pow((0.3 - u) / 0.3, 1.25);
    return v;
  };
  const P = (u, v, buckle) => {
    let vv = v;
    if (buckle && c > 0) vv += c * 0.045 * Math.sin(Math.PI * clamp((u - 0.68) / 0.3, 0, 1));
    return [x + cu(u) * L, gy - vv * L];
  };
  const wr = 0.0672;              // wheel radius (fraction of L)
  const archR = 0.088;

  // ---- body silhouette
  g.save();
  g.beginPath();
  const pts = UPPER.map(([u, v, b]) => P(u, v, b));
  g.moveTo(...pts[0]);
  for (let i = 1; i < pts.length - 1; i++) {
    const m = [(pts[i][0] + pts[i + 1][0]) / 2, (pts[i][1] + pts[i + 1][1]) / 2];
    g.quadraticCurveTo(pts[i][0], pts[i][1], m[0], m[1]);
  }
  g.lineTo(...pts[pts.length - 1]);
  const [fx, fy] = P(WB_U[1], wr);
  const [rx, ry] = P(WB_U[0], wr);
  g.lineTo(fx + archR * L, gy - 0.08 * L);
  g.arc(fx, fy, archR * L, -0.1, Math.PI + 0.1, true);
  g.lineTo(rx + archR * L, gy - 0.08 * L);
  g.arc(rx, ry, archR * L, -0.1, Math.PI + 0.1, true);
  g.closePath();
  g.fillStyle = o.body || '#F2F3EF';
  g.fill();
  // lower body shade and shoulder highlight, clipped to the body
  g.save();
  g.clip();
  g.fillStyle = 'rgba(36,39,44,.07)';
  g.fillRect(x - 10, gy - 0.12 * L, L + 20, 0.12 * L);
  g.fillStyle = 'rgba(255,255,255,.75)';
  g.fillRect(x, gy - 0.178 * L, L, Math.max(1, L * 0.004));
  g.fillStyle = 'rgba(36,39,44,.12)';
  g.fillRect(x, gy - 0.172 * L, L, Math.max(1, L * 0.004));
  g.restore();
  g.lineWidth = Math.max(1.2, L * 0.0045);
  g.strokeStyle = INK;
  g.lineJoin = 'round';
  g.stroke();
  g.restore();

  // ---- greenhouse
  const gp = GLASS.map(([u, v]) => P(u, v, false));
  g.save();
  g.beginPath();
  g.moveTo(...gp[0]);
  for (let i = 1; i < gp.length; i++) g.lineTo(...gp[i]);
  g.closePath();
  g.fillStyle = '#39414B';
  g.fill();
  g.save();
  g.clip();
  if (!o.empty) drawDummy(g, P, L, o);
  // glass sheen
  g.fillStyle = 'rgba(255,255,255,.13)';
  g.beginPath();
  const [sx, sy] = P(0.39, 0.32);
  g.moveTo(sx, sy); g.lineTo(sx + 0.07 * L, sy); g.lineTo(sx - 0.02 * L, sy + 0.12 * L); g.lineTo(sx - 0.09 * L, sy + 0.12 * L);
  g.fill();
  if (c > 0.55) {                       // windscreen crack
    const [cx, cy] = P(0.61, 0.255);
    g.strokeStyle = 'rgba(255,255,255,.6)'; g.lineWidth = 1;
    const r = rng(3);
    for (let i = 0; i < 7; i++) {
      const a = r() * Math.PI * 2, len = (0.02 + r() * 0.04) * L * (c - 0.4);
      g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + Math.cos(a) * len, cy + Math.sin(a) * len); g.stroke();
    }
  }
  g.restore();
  g.lineWidth = Math.max(1, L * 0.0035);
  g.strokeStyle = INK;
  g.stroke();
  g.restore();
  // B-pillar
  const b0 = P(0.466, 0.218), b1 = P(0.472, 0.312), b2 = P(0.488, 0.312), b3 = P(0.484, 0.218);
  g.beginPath(); g.moveTo(...b0); g.lineTo(...b1); g.lineTo(...b2); g.lineTo(...b3); g.closePath();
  g.fillStyle = o.body || '#F2F3EF'; g.fill();
  g.lineWidth = 1; g.strokeStyle = INK; g.stroke();

  // ---- panel lines, handles, mirror
  g.strokeStyle = 'rgba(36,39,44,.55)';
  g.lineWidth = 1;
  line(g, P(0.476, 0.216), P(0.476, 0.09));
  line(g, P(0.645, 0.224), P(0.66, 0.1));
  line(g, P(0.3, 0.214), P(0.292, 0.1));
  line(g, P(0.27, 0.092), P(0.71, 0.092));
  g.fillStyle = 'rgba(36,39,44,.55)';
  for (const u of [0.43, 0.6]) { const [hx, hy] = P(u, 0.176); g.fillRect(hx, hy, 0.03 * L, Math.max(2, 0.006 * L)); }
  const m = [P(0.645, 0.236), P(0.672, 0.236), P(0.667, 0.212), P(0.648, 0.214)];
  g.beginPath(); g.moveTo(...m[0]); m.slice(1).forEach((p) => g.lineTo(...p)); g.closePath();
  g.fillStyle = '#3A4049'; g.fill();

  // ---- lamps
  const [tlx, tly] = P(0.001, 0.188);
  g.save();
  if (o.brake) { g.shadowColor = 'rgba(226,40,32,.85)'; g.shadowBlur = Math.max(10, L * 0.05); }
  g.fillStyle = o.brake ? '#E2281F' : '#8E2C27';
  g.fillRect(tlx - 1, tly, Math.max(4, L * 0.026), L * 0.032);
  g.restore();
  const [hlx, hly] = P(0.962, 0.178);
  g.fillStyle = '#F7F3DF';
  g.strokeStyle = INK; g.lineWidth = 1;
  g.beginPath(); g.ellipse(hlx + 0.012 * L, hly, 0.018 * L, 0.009 * L, -0.35, 0, Math.PI * 2); g.fill(); g.stroke();

  // ---- crush creases
  if (c > 0.04) {
    g.strokeStyle = `rgba(36,39,44,${0.35 + c * 0.4})`;
    g.lineWidth = 1.2;
    const r = rng(11);
    for (let k = 0; k < 3; k++) {
      g.beginPath();
      for (let i = 0; i <= 7; i++) {
        const u = 0.7 + i * 0.04;
        const v = 0.19 - k * 0.045 + (i % 2 ? 1 : -1) * c * 0.012 * (1 + r());
        const [px, py] = P(Math.min(u, 0.99), v, k === 0);
        i ? g.lineTo(px, py) : g.moveTo(px, py);
      }
      g.stroke();
    }
  }

  // ---- calibration targets
  if (o.targets !== false) {
    drawTarget(g, ...P(0.48, 0.296), 0.013 * L, 0);
    drawTarget(g, ...P(0.555, 0.132), 0.021 * L, 0);
    drawTarget(g, ...P(0.105, 0.145), 0.019 * L, 0);
  }

  // ---- wheels
  for (let k = 0; k < 2; k++) {
    const [wx, wy] = P(WB_U[k], wr);
    drawWheel(g, wx, gy - wr * L, wr * L, o, k === 1);
  }
}

function line(g, a, b) { g.beginPath(); g.moveTo(...a); g.lineTo(...b); g.stroke(); }

function drawDummy(g, P, L, o) {
  const lurch = (o.lurch || 0) * (o.belt === false ? 0.085 : 0.042);
  const tilt = (o.lurch || 0) * (o.belt === false ? 0.55 : 0.3);
  // seat
  g.fillStyle = '#2A3038';
  const s = [P(0.49, 0.2), P(0.474, 0.29), P(0.492, 0.295), P(0.51, 0.205)];
  g.beginPath(); g.moveTo(...s[0]); s.slice(1).forEach((p) => g.lineTo(...p)); g.closePath(); g.fill();
  // torso pivots at the hip
  const [hx, hy] = P(0.515, 0.205);
  g.save();
  g.translate(hx, hy);
  g.rotate(tilt);
  g.translate(lurch * L * 0.3, 0);
  const sh = [0.0, -0.055 * L];
  g.strokeStyle = '#7C8593';
  g.lineCap = 'round';
  g.lineWidth = 0.028 * L;
  g.beginPath(); g.moveTo(0, 0); g.lineTo(sh[0] - 0.006 * L, sh[1]); g.stroke();
  // arm to the wheel
  g.lineWidth = 0.011 * L;
  g.beginPath(); g.moveTo(sh[0], sh[1] + 0.006 * L); g.lineTo(0.045 * L, -0.032 * L); g.lineTo(0.068 * L, -0.044 * L); g.stroke();
  // head with its target
  const hr = 0.019 * L;
  g.fillStyle = '#8A93A1';
  g.beginPath(); g.arc(sh[0] + 0.004 * L, sh[1] - 0.026 * L, hr, 0, Math.PI * 2); g.fill();
  drawTarget(g, sh[0] + 0.006 * L, sh[1] - 0.026 * L, hr * 0.45);
  // belt webbing
  if (o.belt !== false) {
    g.strokeStyle = '#E9EAE6';
    g.lineWidth = Math.max(1.5, 0.006 * L);
    g.lineCap = 'butt';
    g.beginPath(); g.moveTo(-0.012 * L, sh[1] - 0.002 * L); g.lineTo(0.017 * L, -0.004 * L); g.stroke();
  }
  g.restore();
  if (o.belt === false) {               // unbuckled: the belt hangs on the pillar
    g.strokeStyle = '#E9EAE6';
    g.lineWidth = Math.max(1.5, 0.006 * L);
    line(g, P(0.468, 0.295), P(0.47, 0.205));
  }
  // steering wheel
  g.strokeStyle = '#1D2126'; g.lineWidth = Math.max(2, 0.008 * L);
  line(g, P(0.59, 0.272), P(0.604, 0.226));
  // airbag
  if (o.airbag > 0) {
    const [ax, ay] = P(0.58, 0.252);
    g.fillStyle = 'rgba(247,247,244,.96)';
    g.strokeStyle = '#B9BBB5'; g.lineWidth = 1;
    g.beginPath(); g.ellipse(ax, ay, 0.034 * L * o.airbag, 0.042 * L * o.airbag, 0.2, 0, Math.PI * 2); g.fill(); g.stroke();
  }
}

function drawWheel(g, x, y, r, o, front) {
  g.fillStyle = '#26292E';
  g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
  g.strokeStyle = '#43474E'; g.lineWidth = Math.max(1, r * 0.06);
  g.beginPath(); g.arc(x, y, r * 0.86, 0, Math.PI * 2); g.stroke();
  g.fillStyle = '#C2C4BF';
  g.beginPath(); g.arc(x, y, r * 0.62, 0, Math.PI * 2); g.fill();
  // brake glow behind the spokes: steady when braking, pulsing with ABS
  if (o.brakeGlow > 0) {
    g.save();
    g.globalAlpha = o.brakeGlow;
    g.strokeStyle = '#E8662A'; g.lineWidth = r * 0.12;
    g.beginPath(); g.arc(x, y, r * 0.5, -0.9, 0.2); g.stroke();
    g.restore();
  }
  // hub target, motion-blurred by its own rotation per frame
  const d = Math.abs(o.wheelDelta || 0);
  const n = clamp(Math.ceil(d / 0.12), 1, 14);
  for (let i = 0; i < n; i++) {
    drawTarget(g, x, y, r * 0.42, (o.wheelAng || 0) - (d * i) / n, n === 1 ? 1 : 1.6 / n);
  }
  g.strokeStyle = '#24272C'; g.lineWidth = 1;
  g.beginPath(); g.arc(x, y, r * 0.62, 0, Math.PI * 2); g.stroke();
}

/* ------------------------------------------------------------------ */
/* camera framing for the frozen frame on a block                      */
/* ------------------------------------------------------------------ */
export function thumbRect(Lay, carX) {
  const { L, gy } = Lay;
  const w = L * 1.32, hgt = (w * 3) / 4;
  return { x: carX - L * 0.1, y: gy - hgt * 0.74, w, h: hgt };
}

/** Render a stand-in frozen frame for a record captured before this page was open. */
export function renderStillFrame(rec, W = 352, H = 264) {
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const g = cv.getContext('2d');
  const Lay0 = layout(1440, 560);
  const carX = Lay0.L * 0.3;
  const r = thumbRect(Lay0, carX);
  const Lay = { ...Lay0, W: r.x + r.w + 10 };
  const pre = rec.pre || {};
  const z = zeroIndex(rec);
  const c = clamp(Math.abs(rec.max_dv_kmh || 0) / 42, 0.15, 1);
  const kind = rec.locked || rec.airbag ? 'barrier' : 'car';
  const S = {
    floorOff: 0, dist: 0, pxPerFrame: 0, blur: 0, bounce: 0, pothole: null,
    carX, crumple: c, brake: true, brakeGlow: 0, belt: pre.belt_driver ? pre.belt_driver[z] !== 0 : true,
    airbag: rec.airbag ? 1 : 0, lurch: 1, wheelAng: 0.4, wheelDelta: 0,
    obstacle: { kind, face: carX + Lay0.L * (1 - 0.13 * c), push: 0 },
  };
  g.scale(W / r.w, H / r.h);
  g.translate(-r.x, -r.y);
  drawScene(g, Lay, S);
  return cv;
}

export function zeroIndex(rec) {
  const p = rec.pre;
  if (!p || !p.t_ms) return 0;
  let z = p.n - 1;
  while (z > 0 && p.t_ms[z] > rec.time_zero_ms) z--;
  return z;
}
