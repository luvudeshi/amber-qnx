/* The test hall scene: gridded wall, track, the test car with its dummy and
 * calibration targets, barrier / struck car / pothole, debris. Pure drawing,
 * used by the live hall and for the frozen frames on the shelf.
 * SPDX-License-Identifier: Apache-2.0 */
import { drawTarget, clamp, FONT_NUM, FONT_UI, rng } from './util.js';

export const CAR_M = 4.6;           // car length, m
export const WHEEL_R_M = 0.31;
const WB_U = [0.19, 0.79];          // wheel centres, fraction of length
const INK = '#24272C';
const WALL = '#E4E5E1';

/** zoom < 1 pulls the camera back (the approach to an obstacle); the car's rear stays put. */
export function layout(W, H, zoom = 1, dpr = 1) {
  const mobile = W < 760;
  const base = mobile ? (W * 0.52) / CAR_M : Math.min(W * 0.33, H * 0.84) / CAR_M;
  const pxm = base * zoom;
  return {
    W, H, pxm, mobile, zoom, dpr,
    L: CAR_M * pxm,
    rear: mobile ? W * 0.1 : W * 0.43,
    gy: Math.round(H * (mobile ? 0.84 : 0.85)),
    floorTop: Math.round(H * (mobile ? 0.66 : 0.63)),
  };
}

/* ------------------------------------------------------------------ */
export function drawScene(g, Lay, S) {
  const { W, H, pxm, gy, floorTop } = Lay;
  drawWall(g, Lay, S);
  // floor: a lighter far band and a darker near band, so the white car stands off it
  g.fillStyle = '#C9CAC4';
  g.fillRect(0, floorTop, W, H - floorTop);
  g.fillStyle = '#A8AAA4';
  g.fillRect(0, floorTop, W, 3);
  const fg = g.createLinearGradient(0, floorTop, 0, floorTop + 0.5 * pxm);
  fg.addColorStop(0, 'rgba(36,39,44,.12)'); fg.addColorStop(1, 'rgba(36,39,44,0)');
  g.fillStyle = fg;
  g.fillRect(0, floorTop + 3, W, 0.5 * pxm);
  g.fillStyle = '#B9BBB5';
  g.fillRect(0, gy + 2, W, H - gy - 2);
  // near-floor lane paint: closer to the camera, so it moves faster than the car plane
  const laneY = gy + (H - gy) * 0.6;
  g.fillStyle = '#E3E4E0';
  const dash = 3 * pxm, gap = 4.5 * pxm, per = dash + gap;
  const off = ((S.floorOff * 1.18) % per + per) % per;
  for (let x = -off; x < W + per; x += per) g.fillRect(x, laneY, dash, Math.max(2, pxm * 0.05));
  // distance ruler on the car plane; nothing under the HTML readout
  g.fillStyle = INK;
  g.font = `600 13px ${FONT_NUM}`;
  g.textAlign = 'center';
  g.textBaseline = 'top';
  const av = S.avoid;
  const hidden = (x) => av && x > av.x0 - 30 && x < av.x1 + 30;
  // S.dist is the world position (m) of the car's rear; metre m sits at carX + (m - dist) * pxm
  const step = pxm < 40 ? 5 : 1;
  const m0 = Math.floor((S.dist - S.carX / pxm) / step) * step - step, m1 = Math.ceil(S.dist + (W - S.carX) / pxm) + 1;
  for (let m = m0; m <= m1; m += step) {
    const x = S.carX + (m - S.dist) * pxm;
    if (hidden(x)) continue;
    const big = m % 5 === 0;
    g.fillRect(Math.round(x), gy + 5, 1.5, big ? 12 : 6);
    if (big && x > 20 && x < W - 20) g.fillText(`${m} m`, x, gy + 20);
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
  if (S.board) drawBoard(g, Lay, S.board);
  // obstacle ahead (struck car), then the car, then the barrier in front
  const ob = S.obstacle;
  if (ob && ob.kind === 'car') {
    drawShadow(g, ob.x, gy, Lay.L);
    drawCar(g, ob.x, gy, Lay.L, { body: '#A9AFB7', empty: true, wheelAng: 0, crumpleRear: ob.crumpleRear || 0, brake: false, targets: false });
  }
  drawShadow(g, S.carX, gy, Lay.L * (1 - 0.12 * S.crumple));
  drawCar(g, S.carX, gy - S.bounce, Lay.L, S);
  if (ob && ob.kind === 'barrier') drawBarrier(g, Lay, ob);
  if (S.debris) drawDebris(g, Lay, S.debris);
}

/* The wall: a cached 1 m tile of the measurement grid, blitted with the parallax offset. */
let tileCache = null;
function wallTile(pxm, hgt, smear, dpr) {
  const key = `${pxm.toFixed(2)}|${hgt}|${smear}|${dpr}`;
  if (tileCache?.key === key) return tileCache.c;
  const c = tileCache?.c || document.createElement('canvas');
  c.width = Math.max(1, Math.round(pxm * dpr));
  c.height = Math.max(1, Math.round(hgt * dpr));
  const g = c.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = WALL;
  g.fillRect(0, 0, pxm, hgt);
  const a = Math.min(1, 1.5 / smear);           // a line that moves d px per frame is smeared d px wide
  const minor = pxm * 0.1;
  if (minor >= 5) {
    g.fillStyle = '#D6D8D2';
    for (let y = hgt - minor; y > 0; y -= minor) g.fillRect(0, Math.round(y), pxm, 1);
    g.globalAlpha = a;
    for (let k = 1; k < 10; k++) if (k !== 5) g.fillRect(k * minor, 0, smear, hgt);
    g.globalAlpha = 1;
  }
  g.fillStyle = '#C5C7C1';
  const major = pxm * 0.5;
  for (let y = hgt - major, k = 1; y > 0; y -= major, k++) g.fillRect(0, Math.round(y), pxm, k % 2 === 0 ? 1.6 : 1);
  g.globalAlpha = a;
  g.fillRect(0, 0, smear + 0.6, hgt);            // the 1 m line
  g.fillRect(major, 0, smear, hgt);              // the 50 cm line
  g.globalAlpha = 1;
  tileCache = { key, c };
  return c;
}

function drawWall(g, Lay, S) {
  const { W, pxm, floorTop } = Lay;
  const par = 0.55;
  const off = S.floorOff * par;
  const smear = Math.max(1, Math.round(S.pxPerFrame * par * 2) / 2);
  const tile = wallTile(pxm, floorTop, smear, Lay.dpr || 1);
  const o = ((off % pxm) + pxm) % pxm;
  for (let x = -o; x < W; x += pxm) g.drawImage(tile, x, 0, pxm, floorTop);
  // the hall lights: brighter toward the track
  const lg = g.createLinearGradient(0, floorTop * 0.5, 0, floorTop);
  lg.addColorStop(0, 'rgba(255,255,255,0)');
  lg.addColorStop(1, 'rgba(255,255,255,.22)');
  g.fillStyle = lg;
  g.fillRect(0, floorTop * 0.5, W, floorTop * 0.5);
  // photogrammetry references: a row of targets fixed to the wall every 3 m
  if (!S.camera) {
    const per = 3 * pxm;
    const ox = ((off % per) + per) % per;
    const y = floorTop - 1.15 * pxm;
    const blurA = S.pxPerFrame > 6 ? 0.5 : 1;
    for (let x = -ox + per * 0.5; x < W + per; x += per) drawTarget(g, x, y, Math.max(5, 0.11 * pxm), 0, blurA);
  }
}

function drawShadow(g, x, gy, L) {
  const grd = g.createRadialGradient(0, 0, 0, 0, 0, 1);
  grd.addColorStop(0, 'rgba(36,39,44,.36)');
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

/** Track-side distance board at the right edge while the obstacle is still out of shot. */
function drawBoard(g, Lay, b) {
  const { W, gy, pxm, mobile } = Lay;
  const x = W - (mobile ? 14 : 34);
  const postH = Math.max(46, 0.9 * pxm);
  g.save();
  // striped post
  const pw = 6;
  for (let i = 0; i * 10 < postH; i++) {
    g.fillStyle = i % 2 ? INK : '#F2C200';
    g.fillRect(x - pw, gy - postH + i * 10, pw, Math.min(10, postH - i * 10));
  }
  // plate
  g.font = `700 ${mobile ? 18 : 24}px ${FONT_NUM}`;
  g.textBaseline = 'alphabetic';
  g.textAlign = 'right';
  const big = `${Math.max(0, Math.round(b.m))} m`;
  const bw = g.measureText(big).width;
  g.font = `500 13px ${FONT_UI}`;
  const sw = g.measureText(b.label).width;
  const w = Math.max(bw, sw) + 20, h = mobile ? 44 : 52;
  const px = x - pw - 6 - w, py = gy - postH - 4;
  g.fillStyle = '#F3F4F1';
  g.fillRect(px, py, w, h);
  g.strokeStyle = INK; g.lineWidth = 1.5;
  g.strokeRect(px + 0.75, py + 0.75, w - 1.5, h - 1.5);
  g.fillStyle = INK;
  g.fillText(b.label, px + w - 10, py + 18);
  g.font = `700 ${mobile ? 18 : 24}px ${FONT_NUM}`;
  g.fillText(big, px + w - 10, py + h - 8);
  g.restore();
}

/** Barrier: a fixed steel-faced block with a deformable honeycomb in front, crushed from its face. */
function drawBarrier(g, Lay, ob) {
  const { W, gy, pxm } = Lay;
  const hcW = 0.62 * pxm;
  const blockX = ob.x + hcW;                   // the rigid block never moves
  const bh = 1.3 * pxm;
  g.fillStyle = '#7B8087';
  g.fillRect(blockX, gy - bh, W - blockX + 20, bh);
  g.fillStyle = '#90959C';
  g.fillRect(blockX, gy - bh, W - blockX + 20, 0.07 * pxm);
  g.fillStyle = '#6A6F76';
  for (let x = blockX + 0.9 * pxm; x < W; x += 0.9 * pxm) g.fillRect(x, gy - bh + 0.07 * pxm, 1.5, bh - 0.07 * pxm);
  g.strokeStyle = INK; g.lineWidth = 2;
  g.strokeRect(blockX + 1, gy - bh + 1, W - blockX + 20, bh - 1);
  drawTarget(g, blockX + 0.55 * pxm, gy - bh + 0.42 * pxm, 0.19 * pxm);
  // aluminium honeycomb at bumper height, its face pushed back to the car's bumper
  const top = gy - 0.92 * pxm, bot = gy - 0.22 * pxm;
  const left = Math.min(blockX - 4, ob.face);
  const squash = (blockX - left) / hcW;         // 1 = untouched
  g.fillStyle = '#DCDEDB';
  g.fillRect(left, top, blockX - left, bot - top);
  g.save();
  g.beginPath(); g.rect(left, top, blockX - left, bot - top); g.clip();
  g.strokeStyle = '#A3A7AB'; g.lineWidth = 1;
  const s = Math.max(6, 0.1 * pxm);
  for (let y = top, row = 0; y < bot + s; y += s * 0.87, row++) {
    for (let x = left - s + (row % 2) * s * 0.5; x < blockX + s; x += s * squash) hex(g, x, y, s * 0.5, 1 / Math.max(0.3, squash));
  }
  // the crushed zone: folded cells, darker
  if (squash < 0.98) {
    g.fillStyle = 'rgba(36,39,44,.18)';
    g.fillRect(left, top, Math.min(blockX - left, 0.12 * pxm), bot - top);
  }
  g.restore();
  g.strokeStyle = INK; g.lineWidth = 1.5;
  g.beginPath();
  // the face buckles where the bumper hits
  const mid = (top + bot) / 2, dent = (1 - squash) * 0.1 * pxm;
  g.moveTo(blockX, top + 0.75); g.lineTo(left + 0.75, top + 0.75);
  g.lineTo(left + 0.75 + dent, mid); g.lineTo(left + 0.75, bot - 0.75); g.lineTo(blockX, bot - 0.75);
  g.stroke();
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

/** Shards thrown from the impact: glass and trim, ballistic in real (record) time. */
export function makeDebris(seed) {
  const r = rng(seed);
  return Array.from({ length: 30 }, (_, i) => ({
    vx: -1.5 + r() * 9, vy: 1 + r() * 5.5, h0: 0.25 + r() * 0.55, size: 0.025 + r() * r() * 0.09,
    spin: (r() - 0.5) * 40, a0: r() * 6.28, kind: i % 3 === 0 ? 'trim' : i % 5 === 0 ? 'lamp' : 'glass', k: r(),
  }));
}
function drawDebris(g, Lay, d) {
  const { pxm, gy } = Lay;
  const t = d.t;
  if (t <= 0) return;
  for (const p of d.list) {
    // landing time: h0 + vy t - g t^2 / 2 = 0
    const tl = (p.vy + Math.sqrt(p.vy * p.vy + 2 * 9.81 * p.h0)) / 9.81;
    const tt = Math.min(t, tl);
    const x = d.x + p.vx * tt * pxm;
    const y = gy - (p.h0 + p.vy * tt - 4.905 * tt * tt) * pxm;
    const s = Math.max(2, p.size * pxm);
    g.save();
    g.translate(x, y);
    g.rotate(p.a0 + p.spin * tt);
    g.beginPath();
    g.moveTo(-s, -s * 0.4); g.lineTo(s * 0.8, -s * 0.6); g.lineTo(s * 0.3, s * 0.7); g.closePath();
    if (p.kind === 'trim') { g.fillStyle = INK; g.fill(); }
    else {
      g.fillStyle = p.kind === 'lamp' ? '#F7F3DF' : 'rgba(214,226,234,.95)';
      g.fill();
      g.strokeStyle = INK; g.lineWidth = 1; g.stroke();
    }
    g.restore();
  }
}

/* ------------------------------------------------------------------ */
/* the car                                                             */
/* ------------------------------------------------------------------ */
// [u, v, fold]: fold marks hood points that buckle in a frontal crush
const UPPER = [
  [0.012, 0.082], [0.0, 0.112], [0.004, 0.168], [0.03, 0.203], [0.12, 0.21], [0.214, 0.215],
  [0.272, 0.262], [0.33, 0.306], [0.4, 0.319], [0.5, 0.319], [0.566, 0.307], [0.624, 0.262],
  [0.672, 0.227], [0.74, 0.218, 1], [0.8, 0.212, 1], [0.86, 0.205, 1], [0.92, 0.196, 1], [0.958, 0.184, 1],
  [0.994, 0.153, 1], [1.0, 0.11, 1], [0.99, 0.08, 1],
];
const GLASS = [[0.305, 0.219], [0.352, 0.29], [0.405, 0.305], [0.535, 0.305], [0.588, 0.27], [0.642, 0.226]];
// hood buckle: two folds, the bigger one peaking at u = 0.86
const fold = (u) => Math.max(0, 1 - Math.abs(u - 0.86) / 0.1) + 0.45 * Math.max(0, 1 - Math.abs(u - 0.74) / 0.07);

/**
 * opts: { body, empty, crumple (front, 0..1), crumpleRear, brake, brakeGlow, belt, airbag, lurch,
 *         wheelAng, wheelDelta, targets }
 */
export function drawCar(g, x, gy, L, o) {
  const c = o.crumple || 0;
  const cr = o.crumpleRear || 0;
  // the front end is pushed back up to 0.135 L (about 0.6 m), the rear in by up to 0.08 L
  const cu = (u) => {
    let v = u;
    if (u > 0.62) v -= c * 0.135 * Math.pow((u - 0.62) / 0.38, 1.15);
    if (u < 0.3) v += cr * 0.08 * Math.pow((0.3 - u) / 0.3, 1.25);
    return v;
  };
  const P = (u, v, f) => {
    let vv = v;
    if (f && c > 0) vv += c * 0.06 * fold(u) - (u > 0.97 ? c * 0.02 : 0);
    return [x + cu(u) * L, gy - vv * L];
  };
  const wr = 0.0672;              // wheel radius (fraction of L)
  const archR = 0.088;

  // ---- body silhouette (crushed points join with straight folds, not curves)
  g.save();
  g.beginPath();
  const pts = UPPER.map(([u, v, f]) => P(u, v, f));
  g.moveTo(...pts[0]);
  for (let i = 1; i < pts.length - 1; i++) {
    if (c > 0.12 && UPPER[i][2]) { g.lineTo(...pts[i]); continue; }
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
  g.fillStyle = o.body || '#F4F5F1';
  g.fill();
  // lower body shade and shoulder highlight, clipped to the body
  g.save();
  g.clip();
  g.fillStyle = 'rgba(36,39,44,.08)';
  g.fillRect(x - 10, gy - 0.12 * L, L + 20, 0.12 * L);
  g.fillStyle = 'rgba(255,255,255,.75)';
  g.fillRect(x, gy - 0.178 * L, L, Math.max(1, L * 0.004));
  g.fillStyle = 'rgba(36,39,44,.12)';
  g.fillRect(x, gy - 0.172 * L, L, Math.max(1, L * 0.004));
  if (c > 0.05) {
    // the crushed front: crumple folds as shaded bands across the fender
    const r = rng(11);
    for (let k = 0; k < 5; k++) {
      const u = 0.83 + k * 0.035 + r() * 0.01;
      const [ax, ay] = P(u, 0.2, true);
      const [bx, by] = P(u - 0.02 - r() * 0.02, 0.06, false);
      g.strokeStyle = `rgba(36,39,44,${0.18 + c * 0.35})`;
      g.lineWidth = Math.max(1, L * 0.004);
      g.beginPath(); g.moveTo(ax, ay); g.lineTo((ax + bx) / 2 + c * L * 0.012 * (k % 2 ? 1 : -1), (ay + by) / 2); g.lineTo(bx, by); g.stroke();
    }
    g.fillStyle = `rgba(36,39,44,${0.1 * c})`;
    const [sx0] = P(0.8, 0.2), [sx1] = P(1, 0.2);
    g.fillRect(sx0, gy - 0.25 * L, sx1 - sx0 + 4, 0.25 * L);
  }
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
  if (c > 0.45) {                       // windscreen: a spider-web crack
    const [cx, cy] = P(0.612, 0.252);
    g.strokeStyle = 'rgba(255,255,255,.75)'; g.lineWidth = 1;
    const r = rng(3);
    const n = 9, R = 0.07 * L * Math.min(1, (c - 0.35) * 1.6);
    const ends = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + r() * 0.5, len = R * (0.6 + r() * 0.6);
      ends.push([a, len]);
      g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + Math.cos(a) * len, cy + Math.sin(a) * len); g.stroke();
    }
    for (const k of [0.35, 0.65]) {
      g.beginPath();
      ends.forEach(([a, len], i) => { const px = cx + Math.cos(a) * len * k, py = cy + Math.sin(a) * len * k; i ? g.lineTo(px, py) : g.moveTo(px, py); });
      g.closePath(); g.stroke();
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
  g.fillStyle = o.body || '#F4F5F1'; g.fill();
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
  const [hlx, hly] = P(0.962, 0.178, true);
  g.strokeStyle = INK; g.lineWidth = 1;
  if (c < 0.3) {
    g.fillStyle = '#F7F3DF';
    g.beginPath(); g.ellipse(hlx + 0.012 * L, hly, 0.018 * L, 0.009 * L, -0.35, 0, Math.PI * 2); g.fill(); g.stroke();
  } else {                              // smashed: an empty socket
    g.fillStyle = '#3A4049';
    g.beginPath(); g.ellipse(hlx + 0.006 * L, hly, 0.012 * L, 0.007 * L, -0.5, 0, Math.PI * 2); g.fill(); g.stroke();
  }

  // ---- calibration targets
  if (o.targets !== false) {
    drawTarget(g, ...P(0.48, 0.296), 0.013 * L, 0);
    drawTarget(g, ...P(0.555, 0.132), 0.021 * L, 0);
    drawTarget(g, ...P(0.105, 0.145), 0.019 * L, 0);
  }

  // ---- wheels (the front one is pushed back with the crush)
  for (let k = 0; k < 2; k++) {
    const [wx] = P(WB_U[k], wr);
    drawWheel(g, wx, gy - wr * L, wr * L, o, k === 1);
  }
}

function line(g, a, b) { g.beginPath(); g.moveTo(...a); g.lineTo(...b); g.stroke(); }

function drawDummy(g, P, L, o) {
  const unbelted = o.belt === false;
  const lurch = (o.lurch || 0) * (unbelted ? 0.12 : 0.06);
  const tilt = (o.lurch || 0) * (unbelted ? 0.7 : 0.42);
  // seat
  g.fillStyle = '#2A3038';
  const s = [P(0.49, 0.2), P(0.474, 0.29), P(0.492, 0.295), P(0.51, 0.205)];
  g.beginPath(); g.moveTo(...s[0]); s.slice(1).forEach((p) => g.lineTo(...p)); g.closePath(); g.fill();
  // steering wheel
  g.strokeStyle = '#1D2126'; g.lineWidth = Math.max(2, 0.008 * L);
  line(g, P(0.59, 0.272), P(0.604, 0.226));
  // airbag: inflates from the wheel hub toward the dummy
  if (o.airbag > 0) {
    const [ax, ay] = P(0.582, 0.255);
    const k = o.airbag;
    g.save();
    g.translate(ax - 0.012 * L * k, ay);
    g.rotate(0.25);
    const rx = 0.05 * L * k, ry = 0.068 * L * k;
    const bg = g.createRadialGradient(-rx * 0.3, -ry * 0.3, 0, 0, 0, Math.max(1, ry));
    bg.addColorStop(0, '#FFFFFF'); bg.addColorStop(1, '#D9DAD5');
    g.fillStyle = bg;
    g.strokeStyle = '#8F9399'; g.lineWidth = 1;
    g.beginPath(); g.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2); g.fill(); g.stroke();
    g.strokeStyle = 'rgba(36,39,44,.18)';
    g.beginPath(); g.ellipse(rx * 0.1, 0, rx * 0.55, ry * 0.7, 0, -1.2, 1.2); g.stroke();
    g.restore();
  }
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
  if (!unbelted) {
    g.strokeStyle = '#E9EAE6';
    g.lineWidth = Math.max(1.5, 0.006 * L);
    g.lineCap = 'butt';
    g.beginPath(); g.moveTo(-0.012 * L, sh[1] - 0.002 * L); g.lineTo(0.017 * L, -0.004 * L); g.stroke();
  }
  g.restore();
  if (unbelted) {                       // unbuckled: the belt hangs on the pillar
    g.strokeStyle = '#E9EAE6';
    g.lineWidth = Math.max(1.5, 0.006 * L);
    line(g, P(0.468, 0.295), P(0.47, 0.205));
  }
}

function drawWheel(g, x, y, r, o) {
  g.fillStyle = '#26292E';
  g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
  g.strokeStyle = '#43474E'; g.lineWidth = Math.max(1, r * 0.06);
  g.beginPath(); g.arc(x, y, r * 0.86, 0, Math.PI * 2); g.stroke();
  g.fillStyle = '#C2C4BF';
  g.beginPath(); g.arc(x, y, r * 0.62, 0, Math.PI * 2); g.fill();
  // brake glow behind the spokes: steady when braking, pulsing gently with ABS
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
  g.strokeStyle = INK; g.lineWidth = 1;
  g.beginPath(); g.arc(x, y, r * 0.62, 0, Math.PI * 2); g.stroke();
}

/* ------------------------------------------------------------------ */
/* obstacle geometry                                                   */
/* ------------------------------------------------------------------ */
/**
 * Where the car and the obstacle are. gapPx: free track between the bumper
 * and the obstacle (null = no obstacle); contact: the crush has begun.
 * Barrier: the rigid block is fixed; the car's rear moves on by the car's own
 * crush plus up to 0.25 m into the honeycomb, so the bumper never leaves it.
 * Struck car: shoved forward up to 0.5 m, its rear crushed.
 */
export function placeObstacle(Lay, kind, gapPx, contact, c) {
  const { L, pxm, rear } = Lay;
  const face0 = rear + L;
  if (!contact) return { carX: rear, obstacle: gapPx == null ? null : { kind, x: face0 + gapPx, face: face0 + gapPx } };
  if (kind === 'barrier') {
    const adv = c * (0.135 * L + 0.25 * pxm);
    const carX = rear + adv;
    return { carX, obstacle: { kind, x: face0, face: carX + L * (1 - 0.135 * c) } };
  }
  const push = c * 0.5 * pxm, crR = c * 0.7;
  const obX = face0 + push;
  const carX = obX + 0.08 * crR * L - L * (1 - 0.135 * c);
  return { carX, obstacle: { kind, x: obX, crumpleRear: crR } };
}

/* ------------------------------------------------------------------ */
/* camera framing for the frozen frame on a block                      */
/* ------------------------------------------------------------------ */
export function thumbRect(Lay, carX) {
  const { L, gy } = Lay;
  const w = L * 1.36, hgt = (w * 3) / 4;
  return { x: carX - L * 0.08, y: gy - hgt * 0.78, w, h: hgt };
}

/** Draw the clean scene (no overlays) cropped to the thumb rect. */
export function renderThumb(Lay, S, W = 352, H = 264) {
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const g = cv.getContext('2d');
  const r = thumbRect(Lay, S.carX);
  g.scale(W / r.w, H / r.h);
  g.translate(-r.x, -r.y);
  drawScene(g, { ...Lay, W: Math.max(Lay.W, r.x + r.w + 10), dpr: 2 }, { ...S, avoid: null, board: null });
  return cv;
}

/** Render a stand-in frozen frame for a record captured before this page was open. */
export function renderStillFrame(rec, W = 352, H = 264) {
  const Lay0 = layout(1440, 520, 1, 2);
  const Lay = { ...Lay0, rear: Lay0.L * 0.3 };
  const pre = rec.pre || {};
  const z = zeroIndex(rec);
  const c = clamp(Math.abs(rec.max_dv_kmh || 0) / 42, 0.15, 1);
  const kind = rec.locked || rec.airbag ? 'barrier' : 'car';
  const pl = placeObstacle(Lay, kind, 0, true, c);
  const S = {
    floorOff: 0, dist: 0, pxPerFrame: 0, blur: 0, bounce: 0, pothole: null, camera: true,
    carX: pl.carX, crumple: c, brake: !!(pre.brake_on && pre.brake_on[z]), brakeGlow: 0,
    belt: pre.belt_driver ? pre.belt_driver[z] !== 0 : true,
    airbag: rec.airbag ? 1 : 0, lurch: 1, wheelAng: 0.4, wheelDelta: 0, obstacle: pl.obstacle,
  };
  return renderThumb(Lay, S, W, H);
}

export function zeroIndex(rec) {
  const p = rec.pre;
  if (!p || !p.t_ms) return 0;
  let z = p.n - 1;
  while (z > 0 && p.t_ms[z] > rec.time_zero_ms) z--;
  return z;
}

