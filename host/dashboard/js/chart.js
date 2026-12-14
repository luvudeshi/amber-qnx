/* Line charts on canvas: 2px lines, hairline grid, one y-axis per chart,
 * crosshair + one tooltip listing every series in the group, keyboard
 * stepping, direct end labels, threshold lines and citation highlights.
 * SPDX-License-Identifier: Apache-2.0 */
import { fitCanvas, h, FONT_UI, FONT_NUM, clamp } from './util.js';

const INK = '#24272C', INK2 = '#5B6068', BASE = '#B9BBB5';
const SURFACES = { '#ECEDE9': '#D9DBD5', '#DCDDD8': '#CBCDC7' };   // surface -> grid one step off it

export class LineChart {
  /**
   * o: { name, unit, color, fmt(v), y: [lo, hi] | (vals) => [lo, hi], ticks(lo, hi) => [], showX,
   *      xTicks: [[x, label]], xTicksNarrow, refs: [{y, label}], vlines: [{x, label}], endLabel: bool,
   *      labelAt: x (put the direct label on this x, not the last sample), labelFmt(v) (the direct label's
 *      text, default fmt), tailAfter: x (tint the line past it),
   *      surface: the background the chart sits on }
   */
  constructor(host, o) {
    this.host = host;
    this.c = host.querySelector('canvas');
    this.o = o;
    this.xs = []; this.ys = []; this.bands = []; this.x = [0, 1];
    this.hi = null;                      // citation highlight {x} | {x0, x1}
    this.group = null;
    this.surface = o.surface || '#ECEDE9';
    this.grid = SURFACES[this.surface] || '#D3D5CF';
  }
  set({ xs, ys, bands = [], x }) {
    this.xs = xs; this.ys = ys; this.bands = bands;
    if (x) this.x = x;
    this.draw();
  }
  domainY() {
    const y = this.o.y;
    if (typeof y === 'function') return y(this.ys);
    return y;
  }
  geom() {
    const { w, h: H } = { w: this.c.clientWidth, h: this.c.clientHeight };
    const L = 40, R = this.o.endLabel === false ? 10 : (this.o.endPad || 86), T = 20, B = this.o.showX === false ? 6 : 24;
    const [y0, y1] = this.domainY();
    const [x0, x1] = this.x;
    const X = (v) => L + ((v - x0) / (x1 - x0)) * (w - L - R);
    const Y = (v) => T + (1 - (v - y0) / (y1 - y0)) * (H - T - B);
    return { w, H, L, R, T, B, y0, y1, x0, x1, X, Y };
  }
  nearest(xv) {
    const xs = this.xs;
    if (!xs.length) return -1;
    let lo = 0, hi = xs.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (xs[m] < xv) lo = m; else hi = m; }
    return Math.abs(xs[lo] - xv) <= Math.abs(xs[hi] - xv) ? lo : hi;
  }
  draw() {
    if (!this.c.clientWidth) return;
    const { g } = fitCanvas(this.c);
    const G = this.geom();
    const { w, H, L, R, T, B, y0, y1, x0, x1, X, Y } = G;
    const o = this.o;
    g.clearRect(0, 0, w, H);

    // title: one series per chart, so the title names it (no legend box)
    g.font = `500 13px ${FONT_UI}`;
    g.fillStyle = INK2;
    g.textBaseline = 'alphabetic';
    g.fillText(o.title, L, 13);

    // brake bands
    g.fillStyle = 'rgba(36,39,44,.09)';
    for (const [a, b] of this.bands) {
      const xa = clamp(X(a), L, w - R), xb = clamp(X(b), L, w - R);
      if (xb > xa) g.fillRect(xa, T, Math.max(1, xb - xa), H - T - B);
    }
    // citation range highlight
    if (this.hi && this.hi.x0 != null) {
      g.fillStyle = 'rgba(242,194,0,.32)';
      const xa = clamp(X(this.hi.x0), L, w - R), xb = clamp(X(this.hi.x1), L, w - R);
      g.fillRect(xa, T, Math.max(3, xb - xa), H - T - B);
    }

    // grid + y ticks
    const ticks = (o.ticks || niceTicks)(y0, y1);
    g.font = `500 13px ${FONT_NUM}`;
    g.textAlign = 'right';
    g.textBaseline = 'middle';
    g.lineWidth = 1;
    for (const t of ticks) {
      const yy = Math.round(Y(t)) + 0.5;
      g.strokeStyle = t === 0 ? BASE : this.grid;
      g.beginPath(); g.moveTo(L, yy); g.lineTo(w - R, yy); g.stroke();
      g.fillStyle = INK2;
      g.fillText(fmtTick(t), L - 8, yy);
    }
    // x ticks
    if (o.showX !== false && o.xTicks) {
      g.textAlign = 'center';
      g.textBaseline = 'alphabetic';
      const xt = w - L - R < 300 && o.xTicksNarrow ? o.xTicksNarrow : o.xTicks;
      for (const [xv, label] of xt) {
        const xx = X(xv);
        if (xx < L - 1 || xx > w - R + 1) continue;
        g.fillStyle = INK2;
        g.fillText(label, clamp(xx, L + 14, w - R - 14), H - 6);
      }
    }
    // vertical reference (time zero)
    for (const v of o.vlines || []) {
      const xx = Math.round(X(v.x)) + 0.5;
      g.strokeStyle = INK2; g.lineWidth = 1;
      g.beginPath(); g.moveTo(xx, T); g.lineTo(xx, H - B); g.stroke();
      if (v.label) {                       // at the foot of the plot, clear of the line
        g.font = `500 13px ${FONT_UI}`; g.textAlign = 'right'; g.textBaseline = 'alphabetic';
        const tw = g.measureText(v.label).width;
        g.fillStyle = this.surface; g.fillRect(xx - 8 - tw, H - B - 19, tw + 6, 16);
        g.fillStyle = INK;
        g.fillText(v.label, xx - 5, H - B - 6);
      }
    }
    // thresholds: dashed, because they are thresholds
    for (const r of o.refs || []) {
      const yy = Math.round(Y(r.y)) + 0.5;
      g.save();
      g.strokeStyle = INK; g.lineWidth = 1; g.setLineDash([5, 4]);
      g.beginPath(); g.moveTo(L, yy); g.lineTo(w - R, yy); g.stroke();
      g.restore();
    }

    // the line
    const xs = this.xs, ys = this.ys;
    let last = -1;
    if (xs.length) {
      g.save();
      g.beginPath(); g.rect(L, T - 2, w - L - R, H - T - B + 4); g.clip();
      g.lineWidth = 2; g.lineJoin = 'round'; g.lineCap = 'round';
      const cut = o.tailAfter ?? Infinity;
      for (const part of ['main', 'tail']) {
        g.strokeStyle = o.color;
        g.globalAlpha = part === 'tail' ? 0.35 : 1;
        g.beginPath();
        let started = false;
        for (let i = 0; i < xs.length; i++) {
          if (xs[i] < x0 - 1e-9 || xs[i] > x1 + 1e-9 || ys[i] == null) continue;
          const inTail = xs[i] > cut + 1e-9;
          if (part === 'main' ? inTail : xs[i] < cut - 1e-9) continue;
          const px = X(xs[i]), py = Y(clamp(ys[i], y0, y1));
          if (!started) { g.moveTo(px, py); started = true; } else g.lineTo(px, py);
          if (part === 'main') last = i;
        }
        g.stroke();
      }
      g.globalAlpha = 1;
      g.restore();
    }
    // threshold labels: right end, above their line, on a surface chip drawn over the series
    for (const r of o.refs || []) {
      const yy = Math.round(Y(r.y)) + 0.5;
      g.font = `500 13px ${FONT_UI}`; g.textAlign = 'right'; g.textBaseline = 'alphabetic';
      const tw = g.measureText(r.label).width;
      g.fillStyle = this.surface; g.fillRect(w - R - tw - 6, yy - 18, tw + 6, 15);
      g.fillStyle = INK;
      g.fillText(r.label, w - R - 3, yy - 6);
    }
    if (o.labelAt != null && xs.length) last = this.nearestAtOrBefore(o.labelAt);
    // direct label (text in text ink, keyed by a dot in the series colour)
    if (o.endLabel !== false && last >= 0) {
      const px = X(xs[last]), py = Y(clamp(ys[last], y0, y1));
      dot(g, px, py, o.color, this.surface);
      g.font = `700 18px ${FONT_NUM}`; g.fillStyle = INK; g.textAlign = 'left'; g.textBaseline = 'middle';
      const txt = (o.labelFmt || o.fmt)(ys[last]);
      const tw = g.measureText(txt).width;
      const ly = clamp(py, T + 8, H - B - 8);
      let lx = Math.max(px + 9, w - R + 6);
      if (lx + tw > w - 2) {                 // no room in the gutter: sit the label above the point instead
        lx = w - 2 - tw;
        g.fillStyle = this.surface; g.fillRect(lx - 3, ly - 30, tw + 6, 20);
        g.fillStyle = INK; g.fillText(txt, lx, ly - 20);
      } else g.fillText(txt, lx, ly);
    }
    // citation point highlight: a calibration-target marker on the point
    if (this.hi && this.hi.x != null && xs.length) {
      const i = this.nearest(this.hi.x);
      if (i >= 0) {
        const px = X(xs[i]), py = Y(clamp(ys[i], y0, y1));
        g.fillStyle = this.surface; g.beginPath(); g.arc(px, py, 9, 0, 7); g.fill();
        g.lineWidth = 2; g.strokeStyle = INK; g.beginPath(); g.arc(px, py, 7, 0, 7); g.stroke();
        g.fillStyle = '#F2C200'; g.beginPath(); g.arc(px, py, 5, 0, 7); g.fill();
        g.fillStyle = INK; g.beginPath(); g.moveTo(px, py); g.arc(px, py, 5, -Math.PI / 2, 0); g.closePath(); g.fill();
        g.beginPath(); g.moveTo(px, py); g.arc(px, py, 5, Math.PI / 2, Math.PI); g.closePath(); g.fill();
      }
    }
    // crosshair
    const hi = this.group?.hover;
    if (hi != null && xs.length) {
      const i = this.nearest(hi);
      if (i >= 0 && xs[i] >= x0 && xs[i] <= x1) {
        const px = Math.round(X(xs[i])) + 0.5;
        g.strokeStyle = INK; g.lineWidth = 1;
        g.beginPath(); g.moveTo(px, T); g.lineTo(px, H - B); g.stroke();
        if (ys[i] != null) dot(g, X(xs[i]), Y(clamp(ys[i], y0, y1)), o.color, this.surface);
      }
    }
  }
  nearestAtOrBefore(xv) {
    let i = this.nearest(xv);
    while (i > 0 && this.xs[i] > xv + 1e-9) i--;
    return i;
  }
}

function dot(g, x, y, color, surface) {
  g.fillStyle = surface; g.beginPath(); g.arc(x, y, 6, 0, 7); g.fill();
  g.fillStyle = color; g.beginPath(); g.arc(x, y, 4, 0, 7); g.fill();
}

export function niceTicks(lo, hi, n = 4) {
  const span = hi - lo;
  const raw = span / n;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => span / s <= n + 0.01) || p * 10;
  const out = [];
  for (let t = Math.ceil(lo / step) * step; t <= hi + 1e-9; t += step) out.push(Math.round(t * 1e6) / 1e6);
  return out;
}
const fmtTick = (t) => (Math.abs(t) < 1e-9 ? '0' : String(t).replace('-', '−'));

/** Charts sharing an x axis: one hover position, one tooltip listing every series. */
export class ChartGroup {
  constructor(charts, { fmtX }) {
    this.charts = charts;
    this.fmtX = fmtX;
    this.hover = null;
    this.tip = h('div', { class: 'tip', hidden: true, 'aria-hidden': 'true' });
    // keyboard reading is announced through one polite live line per group
    this.say = h('p', { class: 'vh', role: 'status', 'aria-live': 'polite' });
    charts[0].host.parentElement.append(this.say);
    for (const c of charts) {
      c.group = this;
      const host = c.host;
      host.tabIndex = 0;
      host.setAttribute('role', 'group');
      host.setAttribute('aria-roledescription', 'chart');
      host.setAttribute('aria-label', `${c.o.title}. Use the arrow keys to read values; the table below has them all.`);
      host.addEventListener('pointermove', (e) => this.point(c, e));
      host.addEventListener('pointerleave', () => this.clear());
      host.addEventListener('focus', () => { if (this.hover == null) this.setIndex(c, c.xs.length - 1); });
      host.addEventListener('blur', () => this.clear());
      host.addEventListener('keydown', (e) => {
        if (!c.xs.length) return;
        let i = c.nearest(this.hover ?? c.xs[c.xs.length - 1]);
        const step = e.shiftKey ? 10 : 1;
        if (e.key === 'ArrowLeft') i -= step;
        else if (e.key === 'ArrowRight') i += step;
        else if (e.key === 'Home') i = 0;
        else if (e.key === 'End') i = c.xs.length - 1;
        else if (e.key === 'Escape') { this.clear(); return; }
        else return;
        e.preventDefault();
        this.setIndex(c, clamp(i, 0, c.xs.length - 1));
        this.announce = true;
      });
    }
  }
  point(c, e) {
    const r = c.c.getBoundingClientRect();
    const G = c.geom();
    const px = clamp(e.clientX - r.left, G.L, G.w - G.R);
    const xv = G.x0 + ((px - G.L) / (G.w - G.L - G.R)) * (G.x1 - G.x0);
    const i = c.nearest(xv);
    if (i < 0) return;
    this.setIndex(c, i);
  }
  setIndex(c, i) {
    if (i < 0 || !c.xs.length) return;
    this.hover = c.xs[i];
    this.active = c;
    this.redraw();
  }
  clear() { this.hover = null; this.tip.hidden = true; this.redraw(); }
  redraw() {
    for (const c of this.charts) c.draw();
    if (this.hover == null || !this.active) return;
    const c = this.active;
    const i = c.nearest(this.hover);
    const G = c.geom();
    const tip = this.tip;
    tip.replaceChildren(h('div', { class: 't', text: this.fmtX(c.xs[i]) }));
    for (const s of this.charts) {
      const j = s.nearest(this.hover);
      const v = j >= 0 ? s.ys[j] : null;
      tip.append(h('div', { class: 'r', style: `--c:${s.o.color}` }, h('i'), h('b', { text: v == null ? 'n/a' : s.o.fmt(v) }), h('span', { text: s.o.name })));
    }
    for (const x of this.extras?.(c.xs[i]) || []) tip.append(h('div', { class: 'r' }, h('span', { text: x })));
    if (this.announce) {
      this.announce = false;
      this.say.textContent = [...tip.children].map((d) => [...d.childNodes].map((n) => n.textContent).filter(Boolean).reverse().join(' ')).join(', ');
    }
    if (tip.parentNode !== c.host) c.host.append(tip);
    tip.hidden = false;
    const px = G.X(c.xs[i]);
    tip.classList.toggle('flip', px > G.w * 0.6);
    tip.style.left = `${px}px`;
    tip.style.top = `${G.T + (G.H - G.T - G.B) / 2}px`;
  }
  draw() { this.charts.forEach((c) => c.draw()); if (this.hover != null) this.redraw(); }
}

/** Contiguous runs of a 0/1 array as [x0, x1] intervals. */
export function runs(xs, flags, dx) {
  const out = [];
  let s = null;
  for (let i = 0; i < flags.length; i++) {
    if (flags[i] && s == null) s = xs[i];
    if (!flags[i] && s != null) { out.push([s, xs[i]]); s = null; }
  }
  if (s != null) out.push([s, xs[xs.length - 1] + dx]);
  return out;
}

/** Table twin of a chart group: rows of {label: value}. */
export function fillTable(details, cols, rows) {
  const div = details.querySelector('div');
  const t = h('table', {},
    h('thead', {}, h('tr', {}, cols.map((c) => h('th', { scope: 'col', text: c })))),
    h('tbody', {}, rows.map((r) => h('tr', {}, r.map((v) => h('td', { text: v }))))));
  div.replaceChildren(t);
}
