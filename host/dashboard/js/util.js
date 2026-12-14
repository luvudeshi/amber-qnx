/* Amber dashboard helpers.  SPDX-License-Identifier: Apache-2.0 */

export const $ = (id) => document.getElementById(id);

/** Tiny DOM builder. Text always goes in through textContent (data from the target is untrusted). */
export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v == null) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') el.style.cssText = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const RM_QUERY = window.matchMedia('(prefers-reduced-motion: reduce)');
const RM_FORCED = new URLSearchParams(location.search).get('reducedmotion');
/** prefers-reduced-motion, or ?reducedmotion=1 for testing. */
export const reducedMotion = () => (RM_FORCED != null ? RM_FORCED !== '0' : RM_QUERY.matches);

export const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
export const lerp = (a, b, t) => a + (b - a) * t;
export const ease = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
export const easeOut = (t) => 1 - Math.pow(1 - clamp(t, 0, 1), 3);
export const easeIn = (t) => Math.pow(clamp(t, 0, 1), 2.2);

export const signed = (x, d = 2) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x).toFixed(d)}`;
export const minus = (s) => String(s).replace(/^-/, '−');
export const hashFrag = (h, n = 6) => (h ? h.slice(0, n) : '');
export const groupHex = (h, n = 16) => (h || '').slice(0, n).replace(/(.{4})(?=.)/g, '$1 ');

/** The yellow/black quadrant target stuck on crash-test cars, dummies and barriers. */
export function drawTarget(g, x, y, r, rot = 0, alpha = 1) {
  g.save();
  g.globalAlpha *= alpha;
  g.translate(x, y);
  g.rotate(rot);
  g.fillStyle = '#F2C200';
  g.beginPath(); g.arc(0, 0, r, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#24272C';
  g.beginPath(); g.moveTo(0, 0); g.arc(0, 0, r, -Math.PI / 2, 0); g.closePath(); g.fill();
  g.beginPath(); g.moveTo(0, 0); g.arc(0, 0, r, Math.PI / 2, Math.PI); g.closePath(); g.fill();
  g.lineWidth = Math.max(1, r * 0.14);
  g.strokeStyle = '#24272C';
  g.beginPath(); g.arc(0, 0, r, 0, Math.PI * 2); g.stroke();
  g.restore();
}

/** Seeded PRNG so a record's bubbles and cracks look the same every time. */
export function rng(seed) {
  let s = (seed >>> 0) || 0x9e3779b9;
  return () => {
    s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0;
    return (s & 0xffffff) / 0x1000000;
  };
}

/** Size a canvas's backing store to its CSS box; returns {g, w, h, dpr}. */
export function fitCanvas(c, maxDpr = 2) {
  const dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
  const w = Math.max(1, Math.round(c.clientWidth));
  const hgt = Math.max(1, Math.round(c.clientHeight));
  if (c.width !== Math.round(w * dpr) || c.height !== Math.round(hgt * dpr)) {
    c.width = Math.round(w * dpr);
    c.height = Math.round(hgt * dpr);
  }
  const g = c.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { g, w, h: hgt, dpr };
}

/* Same stacks as style.css: Barlow when fonts/ has it, else Avenir Next (real 400-800 weights). */
export const FONT_NUM = '"Barlow Condensed", "Avenir Next Condensed", "DIN Condensed", "Arial Narrow", sans-serif';
export const FONT_UI = '"Barlow", "Avenir Next", "Segoe UI", system-ui, sans-serif';
