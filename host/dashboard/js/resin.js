/* Amber resin: the flood over the frozen frame, and the blocks on the shelf.
 * Drawn as a lit volume, not a colour layer: a honey body the subject glows
 * through, light from inside, caustics, Fresnel darkening toward the edges,
 * a bevelled rim with a specular line, bubbles at three depths, and letters
 * cut into it.  SPDX-License-Identifier: Apache-2.0 */
import { drawTarget, rng, clamp, FONT_NUM } from './util.js';

/** Height of the resin surface at x. */
export function surfaceY(x, level, t, amp) {
  return level + amp * (13 * Math.sin(x * 0.0062 + t * 1.15) + 7 * Math.sin(x * 0.019 - t * 1.9) + 3.5 * Math.sin(x * 0.043 + t * 2.7));
}

export function makeBubbles(W, H, seed = 5, n = 64) {
  const r = rng(seed);
  return Array.from({ length: n }, () => {
    const depth = r() < 0.45 ? 0 : r() < 0.7 ? 1 : 2;      // far, mid, near
    return {
      x: r() * W, y: H * (0.2 + r() * 1.0), depth,
      r: [1, 2, 3.4][depth] + r() * r() * [1.6, 3.2, 6][depth],
      v: [4, 9, 16][depth] + r() * 10, w: r() * 6.28,
    };
  });
}

/** Caustic light: soft spots and thin bright filaments, drawn once per freeze. */
export function makeCaustics(W, H, seed = 9) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(W)); c.height = Math.max(1, Math.round(H));
  const g = c.getContext('2d');
  const r = rng(seed);
  for (let i = 0; i < Math.round((W * H) / 5200); i++) {
    const x = r() * W, y = r() * H, rad = 5 + r() * r() * 34;
    const sg = g.createRadialGradient(x, y, 0, x, y, rad);
    sg.addColorStop(0, `rgba(255,228,160,${0.1 + r() * 0.22})`);
    sg.addColorStop(1, 'rgba(255,228,160,0)');
    g.fillStyle = sg;
    g.fillRect(x - rad, y - rad, rad * 2, rad * 2);
  }
  g.filter = 'blur(1.2px)';
  g.lineCap = 'round';
  for (let i = 0; i < Math.round(W / 26); i++) {
    let x = r() * W, y = r() * H;
    g.strokeStyle = `rgba(255,240,200,${0.12 + r() * 0.2})`;
    g.lineWidth = 0.8 + r() * 1.4;
    g.beginPath(); g.moveTo(x, y);
    for (let k = 0; k < 3; k++) {
      const nx = x + (r() - 0.5) * 120, ny = y + (r() - 0.5) * 60;
      g.quadraticCurveTo(x + (r() - 0.5) * 90, y + (r() - 0.5) * 90, nx, ny);
      x = nx; y = ny;
    }
    g.stroke();
  }
  g.filter = 'none';
  return c;
}

/**
 * The resin body over whatever is already drawn in (x, y, w, h), clipped by
 * the caller. src: the picture inside (for the glow-through pass).
 * o: { focus: {x, y}, caustics, drift, depthTop, depthBottom }
 */
function body(g, src, x, y, w, h, o) {
  // 1. the honey body: light at the top, deeper amber below. Multiply keeps the ink.
  g.globalCompositeOperation = 'multiply';
  const grd = g.createLinearGradient(0, o.depthTop ?? y, 0, o.depthBottom ?? y + h);
  grd.addColorStop(0, '#FFD995');
  grd.addColorStop(0.5, '#EFA341');
  grd.addColorStop(1, '#BE6912');
  g.fillStyle = grd;
  g.fillRect(x, y, w, h);
  // 2. the subject glows through: whites and yellows come back as honey
  g.globalCompositeOperation = 'screen';
  g.globalAlpha = 0.13;
  if (src) g.drawImage(src, x, y, w, h);
  g.globalAlpha = 1;
  // 3. light from inside, behind the subject
  const f = o.focus || { x: x + w * 0.5, y: y + h * 0.55 };
  let rg = g.createRadialGradient(f.x, f.y, 0, f.x, f.y, Math.max(w, h) * 0.55);
  rg.addColorStop(0, 'rgba(255,190,80,.46)');
  rg.addColorStop(1, 'rgba(255,190,80,0)');
  g.fillStyle = rg;
  g.fillRect(x, y, w, h);
  rg = g.createRadialGradient(f.x, f.y, 0, f.x, f.y, Math.max(w, h) * 0.16);
  rg.addColorStop(0, 'rgba(255,240,200,.32)');
  rg.addColorStop(1, 'rgba(255,240,200,0)');
  g.fillStyle = rg;
  g.fillRect(x, y, w, h);
  // 4. caustics
  if (o.caustics) {
    g.globalAlpha = 0.85;
    g.drawImage(o.caustics, x + (o.drift || 0), y, w, h);
    g.globalAlpha = 1;
  }
  // 5. Fresnel: the block darkens toward its edges and corners
  g.globalCompositeOperation = 'multiply';
  g.save();
  g.translate(x + w / 2, y + h / 2);
  g.scale(w / 2, h / 2);
  const fr = g.createRadialGradient(0, 0, 0, 0, 0, 1.42);
  fr.addColorStop(0, '#FFFFFF');
  fr.addColorStop(0.55, '#FFFFFF');
  fr.addColorStop(0.85, '#E09A48');
  fr.addColorStop(1, '#8F4A0C');
  g.fillStyle = fr;
  g.fillRect(-1, -1, 2, 2);
  g.restore();
  g.globalCompositeOperation = 'source-over';
}

/** Bevelled rim: bright top-left edges, dark bottom-right falloff, one specular line. */
function bevel(g, x, y, w, h, k, s = 1) {
  if (k <= 0) return;
  g.save();
  g.globalAlpha = k;
  let lg = g.createLinearGradient(0, y, 0, y + 22 * s);
  lg.addColorStop(0, 'rgba(255,246,222,.85)'); lg.addColorStop(1, 'rgba(255,246,222,0)');
  g.fillStyle = lg; g.fillRect(x, y, w, 22 * s);
  lg = g.createLinearGradient(x, 0, x + 16 * s, 0);
  lg.addColorStop(0, 'rgba(255,240,205,.6)'); lg.addColorStop(1, 'rgba(255,240,205,0)');
  g.fillStyle = lg; g.fillRect(x, y, 16 * s, h);
  lg = g.createLinearGradient(0, y + h - 30 * s, 0, y + h);
  lg.addColorStop(0, 'rgba(92,40,0,0)'); lg.addColorStop(1, 'rgba(92,40,0,.55)');
  g.fillStyle = lg; g.fillRect(x, y + h - 30 * s, w, 30 * s);
  lg = g.createLinearGradient(x + w - 24 * s, 0, x + w, 0);
  lg.addColorStop(0, 'rgba(92,40,0,0)'); lg.addColorStop(1, 'rgba(92,40,0,.45)');
  g.fillStyle = lg; g.fillRect(x + w - 24 * s, y, 24 * s, h);
  // specular line along the top and down the left
  const sx = x + 7 * s, sy = y + 6 * s;
  lg = g.createLinearGradient(sx, 0, x + w * 0.75, 0);
  lg.addColorStop(0, 'rgba(255,252,240,.95)'); lg.addColorStop(1, 'rgba(255,252,240,0)');
  g.fillStyle = lg; g.fillRect(sx, sy, w * 0.75 - 7 * s, 1.5 * s);
  lg = g.createLinearGradient(0, sy, 0, y + h * 0.6);
  lg.addColorStop(0, 'rgba(255,252,240,.8)'); lg.addColorStop(1, 'rgba(255,252,240,0)');
  g.fillStyle = lg; g.fillRect(sx, sy, 1.5 * s, h * 0.6 - 6 * s);
  g.restore();
}

function bubbles(g, list, t, surf, H) {
  for (const b of list) {
    const by = b.y - b.v * t;
    const bx = b.x + Math.sin(t * 1.3 + b.w) * 2;
    if (by < surf(bx) + b.r + 2 || by > H + 10) continue;
    if (b.depth === 0) {                          // far: soft, no rim
      g.fillStyle = 'rgba(255,232,180,.28)';
      g.beginPath(); g.arc(bx, by, b.r, 0, 7); g.fill();
      continue;
    }
    // body: a lighter lens with a darker lower rim
    const bg = g.createRadialGradient(bx - b.r * 0.3, by - b.r * 0.35, 0, bx, by, b.r);
    bg.addColorStop(0, 'rgba(255,246,222,.32)');
    bg.addColorStop(0.75, 'rgba(255,226,160,.12)');
    bg.addColorStop(1, 'rgba(120,56,0,.32)');
    g.fillStyle = bg;
    g.beginPath(); g.arc(bx, by, b.r, 0, 7); g.fill();
    g.strokeStyle = 'rgba(255,244,214,.7)'; g.lineWidth = b.depth === 2 ? 1.2 : 0.8;
    g.beginPath(); g.arc(bx, by, b.r, Math.PI * 0.95, Math.PI * 1.75); g.stroke();
    g.fillStyle = 'rgba(255,252,240,.95)';
    g.beginPath(); g.arc(bx - b.r * 0.38, by - b.r * 0.4, Math.max(0.7, b.r * 0.22), 0, 7); g.fill();
  }
}

/**
 * Draw resin over a frozen frame.
 * st: { level, t, amp, refr, sweep (0..1|null), set (0..1), bubbles, caustics, focus, etch: {lines, p} }
 */
export function drawResin(g, frozen, W, H, st) {
  const fw = frozen.width, fh = frozen.height;
  const sy = fh / H;
  g.drawImage(frozen, 0, 0, W, H);
  const pts = [];
  let minY = H;
  for (let x = -8; x <= W + 8; x += 8) {
    const y = surfaceY(x, st.level, st.t, st.amp);
    pts.push([x, y]);
    if (y < minY) minY = y;
  }
  if (minY >= H) return;
  const surf = (x) => surfaceY(x, st.level, st.t, st.amp);
  g.save();
  g.beginPath();
  g.moveTo(-8, H + 4);
  for (const [x, y] of pts) g.lineTo(x, y);
  g.lineTo(W + 8, H + 4);
  g.closePath();
  g.clip();
  // refraction: the frame seen through the resin, a slow lens
  const y0 = Math.max(0, Math.floor(minY));
  for (let y = y0; y < H; y += 3) {
    const dx = st.refr * (3.2 * Math.sin(y * 0.05 + st.t * 0.9) + 2.2 * Math.sin(y * 0.013 - st.t * 0.6));
    const mag = 1 + st.refr * 0.014;
    g.drawImage(frozen, 0, y * sy, fw, 3 * sy, dx - (W * (mag - 1)) / 2, y, W * mag, 3.2);
  }
  const top = Math.max(0, minY);
  body(g, frozen, 0, top, W, H - top, {
    focus: st.focus, caustics: st.caustics, drift: Math.sin(st.t * 0.35) * 14, depthTop: 0, depthBottom: H,
  });
  bubbles(g, st.bubbles || [], st.t, surf, H);
  if (st.sweep != null) {                       // setting: one light sweep through the block
    g.globalCompositeOperation = 'screen';
    const sx = -W * 0.4 + st.sweep * W * 1.8;
    const lg = g.createLinearGradient(sx - 120, 0, sx + 120, H * 0.35);
    lg.addColorStop(0, 'rgba(255,245,220,0)');
    lg.addColorStop(0.5, 'rgba(255,245,220,.6)');
    lg.addColorStop(1, 'rgba(255,245,220,0)');
    g.fillStyle = lg;
    g.fillRect(0, 0, W, H);
    g.globalCompositeOperation = 'source-over';
  }
  if (st.etch) etch(g, st.etch);
  g.restore();

  if (minY > -30) {
    // the meniscus: a viscous lip, thicker as it sets
    const lip = 9 + 10 * (st.set || 0);
    g.save();
    g.beginPath();
    pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    for (let i = pts.length - 1; i >= 0; i--) g.lineTo(pts[i][0], pts[i][1] + lip);
    g.closePath();
    const lgr = g.createLinearGradient(0, st.level - 20, 0, st.level + lip + 20);
    lgr.addColorStop(0, 'rgba(255,240,205,.55)');
    lgr.addColorStop(1, 'rgba(255,220,150,0)');
    g.fillStyle = lgr;
    g.fill();
    g.lineJoin = 'round';
    g.strokeStyle = 'rgba(110,50,0,.4)'; g.lineWidth = 2;
    g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y + lip) : g.moveTo(x, y + lip))); g.stroke();
    g.shadowColor = 'rgba(255,214,140,.9)'; g.shadowBlur = 12;
    g.strokeStyle = 'rgba(255,246,222,.98)'; g.lineWidth = 2.5;
    g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.stroke();
    g.restore();
  } else {
    bevel(g, 0, 0, W, H, st.set ?? 1, 1.4);
    g.strokeStyle = 'rgba(80,36,0,.85)'; g.lineWidth = 1.5;
    g.strokeRect(0.75, 0.75, W - 1.5, H - 1.5);
  }
}

/** Letters cut into the resin, revealed left to right: lit lower-right wall, shadowed upper-left, dark floor. */
export function etch(g, e) {
  g.save();
  let maxX = 0;
  for (const l of e.lines) { g.font = l.font; maxX = Math.max(maxX, l.x + g.measureText(l.text).width); }
  const minX = Math.min(...e.lines.map((l) => l.x));
  const head = minX + (maxX - minX + 20) * clamp(e.p, 0, 1);
  g.beginPath(); g.rect(0, 0, head, 99999); g.clip();
  for (const l of e.lines) cut(g, l.text, l.x, l.y, l.font);
  g.restore();
  if (e.p > 0 && e.p < 1) {                     // the cutting point
    const l = e.lines[0];
    g.save();
    g.shadowColor = 'rgba(255,240,200,1)'; g.shadowBlur = 18;
    g.fillStyle = '#FFF6DE';
    g.beginPath(); g.arc(head, l.y - 30, 3, 0, 7); g.fill();
    g.restore();
  }
}
function cut(g, text, x, y, font) {
  g.font = font; g.textBaseline = 'alphabetic'; g.textAlign = 'left';
  g.fillStyle = 'rgba(255,242,212,.9)';
  g.fillText(text, x + 1.4, y + 1.4);
  g.fillStyle = 'rgba(36,14,0,.8)';
  g.fillText(text, x - 1, y - 1);
  g.fillStyle = 'rgba(84,36,2,.94)';
  g.fillText(text, x, y);
}

/* ------------------------------------------------------------------ */
/* shelf blocks                                                        */
/* ------------------------------------------------------------------ */
export const BLOCK = { w: 176, h: 132, body: 116 };

function rr(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

const blockCaustics = new Map();

/** rec: { seq, locked, airbag, ok, hash }, thumb: canvas (4:3) */
export function renderBlock(canvas, rec, thumb) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const { w: W, h: H, body: B } = BLOCK;
  canvas.width = W * dpr; canvas.height = H * dpr;
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const r = rng(rec.seq * 7919 + 13);
  // contact shadow and the amber light the block throws on the ledge
  g.save();
  g.translate(W / 2, B + 6);
  g.scale(W * 0.55, 7);
  let rg = g.createRadialGradient(0, 0, 0, 0, 0, 1);
  rg.addColorStop(0, 'rgba(36,39,44,.34)'); rg.addColorStop(1, 'rgba(36,39,44,0)');
  g.fillStyle = rg; g.beginPath(); g.arc(0, 0, 1, 0, 7); g.fill();
  g.restore();
  if (rec.ok !== false) {
    g.save();
    g.translate(W * 0.56, B + 9);
    g.scale(W * 0.46, 7);
    rg = g.createRadialGradient(0, 0, 0, 0, 0, 1);
    rg.addColorStop(0, 'rgba(240,160,40,.55)'); rg.addColorStop(1, 'rgba(240,160,40,0)');
    g.fillStyle = rg; g.beginPath(); g.arc(0, 0, 1, 0, 7); g.fill();
    g.restore();
  }
  const x = 3, y = 3, w = W - 6, h = B - 4;
  g.save();
  rr(g, x, y, w, h, 9);
  g.clip();
  let src = null;
  if (thumb) {
    // cover-fit, refracted
    const s = Math.max(w / thumb.width, h / thumb.height);
    const tw = thumb.width * s, th = thumb.height * s;
    const ox = x + (w - tw) / 2, oy = y + (h - th) / 2;
    const ph = r() * 6;
    for (let yy = 0; yy < th; yy += 2) {
      const dx = 1.4 * Math.sin(yy * 0.09 + ph);
      g.drawImage(thumb, 0, (yy / th) * thumb.height, thumb.width, (2 / th) * thumb.height, ox + dx, oy + yy, tw, 2.2);
    }
    src = thumb;
  } else {
    g.fillStyle = '#DDD9CF'; g.fillRect(x, y, w, h);
  }
  if (!blockCaustics.has(rec.seq)) blockCaustics.set(rec.seq, makeCaustics(w, h, rec.seq * 31 + 7));
  body(g, src, x, y, w, h, { focus: { x: x + w * 0.55, y: y + h * 0.62 }, caustics: blockCaustics.get(rec.seq) });
  // bubbles
  for (let i = 0; i < 12; i++) {
    const d = i < 6 ? 0 : i < 10 ? 1 : 2;
    const bx = x + 8 + r() * (w - 16), by = y + 8 + r() * (h - 16), br = [0.8, 1.4, 2.4][d] + r() * r() * 2.4;
    bubbles(g, [{ x: bx, y: by, r: br, v: 0, w: 0, depth: d }], 0, () => -1e9, H);
  }
  // seq cut into the lower left corner
  cut(g, String(rec.seq), x + 10, y + h - 10, `800 34px ${FONT_NUM}`);
  if (rec.ok === false) {
    // clouded: whatever is inside can't be trusted
    g.fillStyle = 'rgba(238,234,226,.62)';
    g.fillRect(x, y, w, h);
    for (let i = 0; i < 7; i++) {
      const cx = x + r() * w, cy = y + r() * h, rad = 14 + r() * 30;
      const cg = g.createRadialGradient(cx, cy, 0, cx, cy, rad);
      cg.addColorStop(0, 'rgba(250,248,244,.55)'); cg.addColorStop(1, 'rgba(250,248,244,0)');
      g.fillStyle = cg; g.fillRect(x, y, w, h);
    }
    // cracks from one point
    const px = x + w * (0.35 + r() * 0.3), py = y + h * (0.3 + r() * 0.3);
    for (let k = 0; k < 6; k++) {
      let a = (k / 6) * Math.PI * 2 + r() * 0.6, cx = px, cy = py;
      const pts = [[cx, cy]];
      for (let s = 0; s < 6; s++) { a += (r() - 0.5) * 0.9; cx += Math.cos(a) * (7 + r() * 10); cy += Math.sin(a) * (7 + r() * 10); pts.push([cx, cy]); }
      g.lineWidth = 1.6; g.strokeStyle = 'rgba(60,40,20,.45)';
      g.beginPath(); pts.forEach(([a1, b1], i) => (i ? g.lineTo(a1 + 0.8, b1 + 0.8) : g.moveTo(a1 + 0.8, b1 + 0.8))); g.stroke();
      g.lineWidth = 1.1; g.strokeStyle = 'rgba(255,255,255,.95)';
      g.beginPath(); pts.forEach(([a1, b1], i) => (i ? g.lineTo(a1, b1) : g.moveTo(a1, b1))); g.stroke();
    }
  } else {
    bevel(g, x, y, w, h, 1, 0.45);
  }
  g.restore();
  // outer edge
  rr(g, x + 0.5, y + 0.5, w - 1, h - 1, 9);
  g.strokeStyle = rec.ok === false ? 'rgba(80,70,60,.6)' : 'rgba(96,44,0,.8)'; g.lineWidth = 1; g.stroke();
  // locked records carry the yellow/black target seal
  if (rec.locked) {
    g.fillStyle = '#F3F3EF';
    g.beginPath(); g.arc(W - 22, 20, 14, 0, 7); g.fill();
    g.strokeStyle = 'rgba(36,39,44,.35)'; g.lineWidth = 1; g.stroke();
    drawTarget(g, W - 22, 20, 11);
  }
}
