/* Amber resin: the flood over the frozen frame, and the blocks on the shelf.
 * SPDX-License-Identifier: Apache-2.0 */
import { drawTarget, rng, clamp, FONT_NUM, FONT_UI } from './util.js';

/** Height of the resin surface at x. */
export function surfaceY(x, level, t, amp) {
  return level + amp * (13 * Math.sin(x * 0.0062 + t * 1.15) + 7 * Math.sin(x * 0.019 - t * 1.9) + 3.5 * Math.sin(x * 0.043 + t * 2.7));
}

export function makeBubbles(W, H, seed = 5, n = 46) {
  const r = rng(seed);
  return Array.from({ length: n }, () => ({
    x: r() * W, y: H * (0.25 + r() * 0.95), r: 1.2 + r() * r() * 5.5, v: 6 + r() * 22, w: r() * 6.28,
  }));
}

/**
 * Draw resin over a frozen frame.
 * st: { level, t, amp, refr, sweep (0..1|null), bubbles, full (bool), etch: {lines:[{text,font,x,y}], p} }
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
  g.save();
  g.beginPath();
  g.moveTo(-8, H + 4);
  for (const [x, y] of pts) g.lineTo(x, y);
  g.lineTo(W + 8, H + 4);
  g.closePath();
  g.clip();
  // refraction: the frame seen through moving resin
  const y0 = Math.max(0, Math.floor(minY));
  for (let y = y0; y < H; y += 3) {
    const dx = st.refr * (3.2 * Math.sin(y * 0.05 + st.t * 0.9) + 2.2 * Math.sin(y * 0.013 - st.t * 0.6));
    const mag = 1 + st.refr * 0.012;
    g.drawImage(frozen, 0, y * sy, fw, 3 * sy, dx - (W * (mag - 1)) / 2, y, W * mag, 3.2);
  }
  // the resin colour: honey at the surface, deep amber below
  g.globalCompositeOperation = 'multiply';
  const top = Math.max(0, minY);
  const grd = g.createLinearGradient(0, top, W * 0.25, H);
  grd.addColorStop(0, '#F8D58C');
  grd.addColorStop(0.35, '#E09A3A');
  grd.addColorStop(1, '#9A520C');
  g.fillStyle = grd;
  g.fillRect(0, top, W, H - top);
  // light inside the resin
  g.globalCompositeOperation = 'screen';
  const glows = [[0.18, 0.35, 0.42], [0.62, 0.22, 0.3], [0.8, 0.7, 0.36]];
  for (const [gx, gy, rr] of glows) {
    const cx = W * gx + Math.sin(st.t * 0.4 + gx * 9) * 30, cy = H * gy;
    const rg = g.createRadialGradient(cx, cy, 0, cx, cy, W * rr);
    rg.addColorStop(0, 'rgba(255,214,140,.32)');
    rg.addColorStop(1, 'rgba(255,214,140,0)');
    g.fillStyle = rg;
    g.fillRect(0, top, W, H - top);
  }
  if (st.sweep != null) {                       // crystallising: one light sweep through the block
    const sx = -W * 0.4 + st.sweep * W * 1.8;
    const lg = g.createLinearGradient(sx - 160, 0, sx + 160, H * 0.4);
    lg.addColorStop(0, 'rgba(255,245,220,0)');
    lg.addColorStop(0.5, 'rgba(255,245,220,.55)');
    lg.addColorStop(1, 'rgba(255,245,220,0)');
    g.fillStyle = lg;
    g.fillRect(0, 0, W, H);
  }
  g.globalCompositeOperation = 'source-over';
  // bubbles caught in it
  for (const b of st.bubbles || []) {
    const by = b.y - b.v * st.t;
    const bx = b.x + Math.sin(st.t * 1.3 + b.w) * 2;
    if (by < surfaceY(bx, st.level, st.t, st.amp) + b.r + 2 || by > H + 10) continue;
    g.strokeStyle = 'rgba(255,238,200,.75)'; g.lineWidth = 1;
    g.beginPath(); g.arc(bx, by, b.r, 0, 7); g.stroke();
    g.fillStyle = 'rgba(255,250,235,.85)';
    g.beginPath(); g.arc(bx - b.r * 0.35, by - b.r * 0.35, Math.max(0.6, b.r * 0.28), 0, 7); g.fill();
  }
  if (st.full) {                                 // crystal planes
    g.strokeStyle = 'rgba(255,240,210,.14)'; g.lineWidth = 1;
    const r = rng(23);
    for (let i = 0; i < 3; i++) {
      g.beginPath(); g.moveTo(r() * W, 0); g.lineTo(r() * W, H); g.stroke();
    }
  }
  if (st.etch) etch(g, st.etch);
  g.restore();
  // the meniscus: a bright viscous lip with a shadow under it
  if (minY > -30) {
    g.save();
    g.lineJoin = 'round';
    g.strokeStyle = 'rgba(120,58,0,.35)'; g.lineWidth = 2;
    g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y + 4) : g.moveTo(x, y + 4))); g.stroke();
    g.shadowColor = 'rgba(255,214,140,.9)'; g.shadowBlur = 10;
    g.strokeStyle = 'rgba(255,240,205,.95)'; g.lineWidth = 2.5;
    g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.stroke();
    g.restore();
  } else {
    // the set block's edge
    g.strokeStyle = 'rgba(255,226,160,.7)'; g.lineWidth = 3;
    g.strokeRect(4, 4, W - 8, H - 8);
    g.strokeStyle = 'rgba(110,55,0,.6)'; g.lineWidth = 1;
    g.strokeRect(1, 1, W - 2, H - 2);
  }
}

/** Letters cut into the resin: dark incision with a light lower edge, revealed left to right. */
export function etch(g, e) {
  g.save();
  let maxX = 0;
  for (const l of e.lines) { g.font = l.font; maxX = Math.max(maxX, l.x + g.measureText(l.text).width); }
  const minX = Math.min(...e.lines.map((l) => l.x));
  const head = minX + (maxX - minX + 20) * clamp(e.p, 0, 1);
  g.beginPath(); g.rect(0, 0, head, 99999); g.clip();
  for (const l of e.lines) {
    g.font = l.font; g.textBaseline = 'alphabetic'; g.textAlign = 'left';
    g.fillStyle = 'rgba(255,236,190,.55)';
    g.fillText(l.text, l.x + 1.5, l.y + 1.5);
    g.fillStyle = 'rgba(78,34,0,.62)';
    g.fillText(l.text, l.x, l.y);
  }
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

/** rec: { seq, locked, airbag, ok, hash }, thumb: canvas (4:3) */
export function renderBlock(canvas, rec, thumb) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const { w: W, h: H, body: B } = BLOCK;
  canvas.width = W * dpr; canvas.height = H * dpr;
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const r = rng(rec.seq * 7919 + 13);
  // shadow and the amber light the block throws on the ledge
  g.save();
  g.translate(W / 2, B + 6);
  g.scale(W * 0.55, 7);
  let rg = g.createRadialGradient(0, 0, 0, 0, 0, 1);
  rg.addColorStop(0, 'rgba(36,39,44,.34)'); rg.addColorStop(1, 'rgba(36,39,44,0)');
  g.fillStyle = rg; g.beginPath(); g.arc(0, 0, 1, 0, 7); g.fill();
  g.restore();
  if (rec.ok !== false) {
    g.save();
    g.translate(W * 0.58, B + 9);
    g.scale(W * 0.42, 6);
    rg = g.createRadialGradient(0, 0, 0, 0, 0, 1);
    rg.addColorStop(0, 'rgba(240,160,40,.5)'); rg.addColorStop(1, 'rgba(240,160,40,0)');
    g.fillStyle = rg; g.beginPath(); g.arc(0, 0, 1, 0, 7); g.fill();
    g.restore();
  }
  const x = 3, y = 3, w = W - 6, h = B - 4;
  g.save();
  rr(g, x, y, w, h, 9);
  g.clip();
  if (thumb) {
    // cover-fit, refracted
    const s = Math.max(w / thumb.width, h / thumb.height);
    const tw = thumb.width * s, th = thumb.height * s;
    const ox = x + (w - tw) / 2, oy = y + (h - th) / 2;
    const ph = r() * 6;
    for (let yy = 0; yy < th; yy += 2) {
      const dx = 1.6 * Math.sin(yy * 0.09 + ph);
      g.drawImage(thumb, 0, (yy / th) * thumb.height, thumb.width, (2 / th) * thumb.height, ox + dx, oy + yy, tw, 2.2);
    }
  } else {
    g.fillStyle = '#DDD9CF'; g.fillRect(x, y, w, h);
  }
  g.globalCompositeOperation = 'multiply';
  const grd = g.createLinearGradient(x, y, x + w * 0.8, y + h);
  grd.addColorStop(0, '#FAD996');
  grd.addColorStop(0.45, '#E29A38');
  grd.addColorStop(1, '#8F4A08');
  g.fillStyle = grd;
  g.fillRect(x, y, w, h);
  g.globalCompositeOperation = 'screen';
  rg = g.createRadialGradient(x + w * 0.25, y + h * 0.2, 0, x + w * 0.25, y + h * 0.2, w * 0.6);
  rg.addColorStop(0, 'rgba(255,226,160,.5)'); rg.addColorStop(1, 'rgba(255,226,160,0)');
  g.fillStyle = rg; g.fillRect(x, y, w, h);
  // specular streak
  const lg = g.createLinearGradient(x, y, x + w * 0.5, y + h * 0.5);
  lg.addColorStop(0.25, 'rgba(255,250,235,0)');
  lg.addColorStop(0.34, 'rgba(255,250,235,.38)');
  lg.addColorStop(0.42, 'rgba(255,250,235,0)');
  g.fillStyle = lg; g.fillRect(x, y, w, h);
  g.globalCompositeOperation = 'source-over';
  // bubbles
  for (let i = 0; i < 9; i++) {
    const bx = x + 8 + r() * (w - 16), by = y + 8 + r() * (h - 16), br = 0.8 + r() * r() * 3.2;
    g.strokeStyle = 'rgba(255,238,200,.7)'; g.lineWidth = 0.8;
    g.beginPath(); g.arc(bx, by, br, 0, 7); g.stroke();
  }
  // seq etched into the lower left corner
  g.font = `800 34px ${FONT_NUM}`;
  g.textBaseline = 'alphabetic';
  g.fillStyle = 'rgba(255,236,190,.5)'; g.fillText(String(rec.seq), x + 10 + 1.2, y + h - 9 + 1.2);
  g.fillStyle = 'rgba(78,34,0,.6)'; g.fillText(String(rec.seq), x + 10, y + h - 9);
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
  }
  g.restore();
  // bevel
  rr(g, x + 0.5, y + 0.5, w - 1, h - 1, 9);
  g.strokeStyle = rec.ok === false ? 'rgba(80,70,60,.6)' : 'rgba(110,55,0,.75)'; g.lineWidth = 1; g.stroke();
  rr(g, x + 2.5, y + 2.5, w - 5, h - 5, 7);
  g.strokeStyle = 'rgba(255,236,190,.55)'; g.lineWidth = 1.5; g.stroke();
  // locked records carry the yellow/black target seal
  if (rec.locked) {
    g.fillStyle = '#F3F3EF';
    g.beginPath(); g.arc(W - 22, 20, 14, 0, 7); g.fill();
    g.strokeStyle = 'rgba(36,39,44,.35)'; g.lineWidth = 1; g.stroke();
    drawTarget(g, W - 22, 20, 11);
  }
  void FONT_UI;
}
