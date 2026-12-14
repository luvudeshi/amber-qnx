/* Procedural textures for the 3D hall: floor paint, the measurement-grid
 * wall, calibration targets, barrier honeycomb and chevrons.
 * SPDX-License-Identifier: Apache-2.0 */
import * as THREE from 'three';

const INK = '#24272C', TARGET = '#F2C200';

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return [c, c.getContext('2d')];
}
function tex(c, { srgb = true, repeat = null, aniso = 8 } = {}) {
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repeat[0], repeat[1]); }
  t.anisotropy = aniso;
  t.needsUpdate = true;
  return t;
}
function noiseRng(seed) {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return (s & 0xffffff) / 0x1000000; };
}

/** The yellow/black quadrant target stuck on crash-test cars, dummies and barriers. */
export function targetTexture(size = 256) {
  const [c, g] = canvas(size, size);
  const r = size / 2 - 2;
  g.translate(size / 2, size / 2);
  g.fillStyle = TARGET; g.beginPath(); g.arc(0, 0, r, 0, Math.PI * 2); g.fill();
  g.fillStyle = INK;
  g.beginPath(); g.moveTo(0, 0); g.arc(0, 0, r, -Math.PI / 2, 0); g.closePath(); g.fill();
  g.beginPath(); g.moveTo(0, 0); g.arc(0, 0, r, Math.PI / 2, Math.PI); g.closePath(); g.fill();
  g.lineWidth = size * 0.035; g.strokeStyle = INK;
  g.beginPath(); g.arc(0, 0, r - g.lineWidth / 2, 0, Math.PI * 2); g.stroke();
  return tex(c);
}

/**
 * Runway paint, one 40 m tile (x -4..4 m, z 0..40 m), 64 px per metre.
 * Alpha carries the paint; worn by noise so it reads as paint on concrete.
 */
export function runwayTexture() {
  const PX = 64, W = 8 * PX, H = 40 * PX;
  const [c, g] = canvas(W, H);
  g.clearRect(0, 0, W, H);
  const X = (m) => (m + 4) * PX;
  // edge lines, calibration yellow
  g.fillStyle = TARGET;
  for (const x of [-2.7, 2.7]) g.fillRect(X(x) - 0.06 * PX, 0, 0.12 * PX, H);
  // metre ticks outside the edge lines, longer every 5 m
  g.fillStyle = '#F4F3EE';
  for (let m = 0; m < 40; m++) {
    const big = m % 5 === 0;
    const len = (big ? 0.5 : 0.22) * PX, y = H - m * PX;
    g.fillRect(X(2.82), y - 0.02 * PX, len, 0.04 * PX);
    g.fillRect(X(-2.82) - len, y - 0.02 * PX, len, 0.04 * PX);
  }
  // the tow-cable slot along the centre: a dark groove with steel lips
  g.fillStyle = 'rgba(20,22,24,1)'; g.fillRect(X(0) - 0.035 * PX, 0, 0.07 * PX, H);
  g.fillStyle = 'rgba(150,154,158,1)';
  g.fillRect(X(-0.07), 0, 0.035 * PX, H); g.fillRect(X(0.035), 0, 0.035 * PX, H);
  // wear: knock holes in the paint
  const r = noiseRng(7);
  g.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 9000; i++) {
    g.globalAlpha = 0.15 + r() * 0.5;
    g.fillRect(r() * W, r() * H, 1 + r() * 3, 1 + r() * 3);
  }
  g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
  const t = tex(c, { repeat: [1, 1] });
  return t;
}

/** The impact zone: a painted box, a 1 m floor target grid with calibration crosses, one texture 8 x 8 m. */
export function impactZoneTexture() {
  const PX = 64, S = 8 * PX;
  const [c, g] = canvas(S, S);
  g.strokeStyle = '#F4F3EE'; g.lineWidth = 0.08 * PX;
  g.strokeRect(0.3 * PX, 0.3 * PX, S - 0.6 * PX, S - 0.6 * PX);
  // the target grid: thin lines every metre, a small cross at each node
  g.globalAlpha = 0.2; g.lineWidth = 0.014 * PX;
  for (let k = 1; k < 8; k++) {
    g.beginPath(); g.moveTo(k * PX, 0.3 * PX); g.lineTo(k * PX, S - 0.3 * PX); g.stroke();
    g.beginPath(); g.moveTo(0.3 * PX, k * PX); g.lineTo(S - 0.3 * PX, k * PX); g.stroke();
  }
  g.globalAlpha = 0.7; g.lineWidth = 0.03 * PX;
  for (let i = 1; i < 8; i++) for (let j = 1; j < 8; j++) {
    const x = i * PX, y = j * PX, l = 0.12 * PX;
    g.beginPath(); g.moveTo(x - l, y); g.lineTo(x + l, y); g.moveTo(x, y - l); g.lineTo(x, y + l); g.stroke();
  }
  // the contact line, calibration yellow, across the box at the obstacle's face (the plane sits 5 m / 3 m either side of it)
  g.globalAlpha = 1; g.fillStyle = TARGET;
  g.fillRect(0.3 * PX, 5 * PX - 0.04 * PX, S - 0.6 * PX, 0.08 * PX);
  const r = noiseRng(3);
  g.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 4000; i++) { g.globalAlpha = 0.2 + r() * 0.5; g.fillRect(r() * S, r() * S, 1 + r() * 3, 1 + r() * 3); }
  return tex(c);
}

/** The backdrop wall: plaster with the 10 cm measurement grid of the 2D hall, 4 x 4 m tile. */
export function gridWallTexture() {
  const PX = 128, S = 4 * PX;
  const [c, g] = canvas(S, S);
  g.fillStyle = '#2E3135'; g.fillRect(0, 0, S, S);
  const r = noiseRng(11);
  for (let i = 0; i < 2600; i++) { g.fillStyle = `rgba(0,0,0,${0.03 + r() * 0.05})`; g.fillRect(r() * S, r() * S, 2 + r() * 10, 2 + r() * 10); }
  g.fillStyle = 'rgba(206,210,214,.5)';
  for (let k = 0; k <= 40; k++) {
    const p = Math.round((k / 40) * S);
    const major = k % 5 === 0;
    const w = major ? 3 : 1.4;
    g.globalAlpha = major ? 1 : 0.75;
    g.fillRect(p - w / 2, 0, w, S); g.fillRect(0, p - w / 2, S, w);
  }
  g.globalAlpha = 1;
  return tex(c, { repeat: [1, 1] });
}

/** Aluminium honeycomb: the struck face shows the cells end-on (colour + bump), the sides show the foil walls. 512 px for 1 m. */
export function honeycombTextures() {
  const S = 512;
  const [c, g] = canvas(S, S);
  const [b, gb] = canvas(S, S);
  const [sd, gs] = canvas(S, S);
  g.fillStyle = '#C9CDD0'; g.fillRect(0, 0, S, S);
  gb.fillStyle = '#fff'; gb.fillRect(0, 0, S, S);
  const R = 11, w = R * Math.sqrt(3);
  const r = noiseRng(17);
  for (let row = -1; row * R * 1.5 < S + R; row++) {
    for (let col = -1; col * w < S + w; col++) {
      const x = col * w + (row % 2 ? w / 2 : 0), y = row * R * 1.5;
      const hex = (ctx, k) => { ctx.beginPath(); for (let i = 0; i < 6; i++) { const a = Math.PI / 6 + i * Math.PI / 3; ctx[i ? 'lineTo' : 'moveTo'](x + R * k * Math.cos(a), y + R * k * Math.sin(a)); } ctx.closePath(); };
      // the cell's inside: dark at the back, lit near the rim
      const gr = g.createRadialGradient(x, y - 2, 1, x, y, R);
      const d = 40 + r() * 25;
      gr.addColorStop(0, `rgb(${d},${d + 2},${d + 4})`); gr.addColorStop(1, '#8E9396');
      hex(g, 0.9); g.fillStyle = gr; g.fill();
      hex(g, 0.95); g.lineWidth = 1.6; g.strokeStyle = '#E4E7E8'; g.stroke();
      hex(gb, 0.9); gb.fillStyle = '#1a1a1a'; gb.fill();
    }
  }
  // sides: thin foil walls running into the block, with a faint sheen
  gs.fillStyle = '#AEB3B6'; gs.fillRect(0, 0, S, S);
  for (let y = 0; y < S; y += 9.5) {
    gs.fillStyle = `rgba(255,255,255,${0.35 + r() * 0.3})`; gs.fillRect(0, y, S, 1.4);
    gs.fillStyle = `rgba(40,44,48,${0.25 + r() * 0.2})`; gs.fillRect(0, y + 4, S, 1.2);
  }
  return { map: tex(c, { repeat: [1, 1] }), bump: tex(b, { srgb: false, repeat: [1, 1] }), side: tex(sd, { repeat: [1, 1] }) };
}

/** Rotational blur over a spinning rim: the spokes smear into soft concentric bands. Alpha only where the rim is. */
export function rimBlurTexture() {
  const S = 256, c0 = S / 2;
  const [c, g] = canvas(S, S);
  const r = noiseRng(41);
  for (let i = 0; i < 70; i++) {
    const rad = (0.2 + 0.78 * (i / 70)) * c0;
    const a = 0.55 + r() * 0.3;
    const v = 18 + Math.round(r() * 30);
    g.strokeStyle = `rgba(${v},${v + 1},${v + 3},${a})`;
    g.lineWidth = c0 / 70 + 0.6;
    g.beginPath(); g.arc(c0, c0, rad, 0, Math.PI * 2); g.stroke();
  }
  // a faint bright band where the rim lip catches the light, and soft inner and outer edges
  g.strokeStyle = 'rgba(190,194,198,.22)'; g.lineWidth = 3; g.beginPath(); g.arc(c0, c0, 0.9 * c0, 0, Math.PI * 2); g.stroke();
  g.globalCompositeOperation = 'destination-in';
  const gr = g.createRadialGradient(c0, c0, 0.1 * c0, c0, c0, c0);
  gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(0.24, 'rgba(0,0,0,1)'); gr.addColorStop(0.9, 'rgba(0,0,0,1)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = gr; g.fillRect(0, 0, S, S);
  return tex(c);
}

/** Brushed steel for the barrier's ballast plates and frame (colour), anisotropic streaks. */
export function brushedTexture() {
  const S = 256;
  const [c, g] = canvas(S, S);
  g.fillStyle = '#7E8387'; g.fillRect(0, 0, S, S);
  const r = noiseRng(29);
  for (let i = 0; i < 900; i++) { const v = r() > 0.5 ? 255 : 0; g.fillStyle = `rgba(${v},${v},${v},${0.03 + r() * 0.05})`; g.fillRect(0, r() * S, S, 0.6 + r() * 1.6); }
  return tex(c, { repeat: [1, 1] });
}

/** Yellow/black chevrons for the barrier's sides. */
export function chevronTexture() {
  const [c, g] = canvas(256, 64);
  g.fillStyle = TARGET; g.fillRect(0, 0, 256, 64);
  g.fillStyle = INK;
  for (let x = -64; x < 320; x += 48) { g.beginPath(); g.moveTo(x, 64); g.lineTo(x + 24, 64); g.lineTo(x + 56, 0); g.lineTo(x + 32, 0); g.closePath(); g.fill(); }
  return tex(c, { repeat: [1, 1] });
}

/** A rough fabric normal-ish bump for the airbag. */
export function fabricBump() {
  const S = 256;
  const [c, g] = canvas(S, S);
  g.fillStyle = '#808080'; g.fillRect(0, 0, S, S);
  const r = noiseRng(21);
  for (let i = 0; i < 70; i++) {
    g.strokeStyle = `rgba(${r() > 0.5 ? 255 : 0},${r() > 0.5 ? 255 : 0},${r() > 0.5 ? 255 : 0},.08)`;
    g.lineWidth = 2 + r() * 8;
    g.beginPath(); g.moveTo(r() * S, r() * S); g.bezierCurveTo(r() * S, r() * S, r() * S, r() * S, r() * S, r() * S); g.stroke();
  }
  return tex(c, { srgb: false, repeat: [2, 2] });
}

/** A soft dark blob for contact shadows under the props. */
export function blobTexture() {
  const S = 128;
  const [c, g] = canvas(S, S);
  const gr = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  gr.addColorStop(0, 'rgba(0,0,0,.6)'); gr.addColorStop(0.6, 'rgba(0,0,0,.25)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = gr; g.fillRect(0, 0, S, S);
  return tex(c, { srgb: false });
}

/** Dark irregular pothole patch with a lighter broken rim (colour + alpha). */
export function potholeTexture() {
  const S = 256;
  const [c, g] = canvas(S, S);
  const r = noiseRng(5);
  const pts = [];
  for (let i = 0; i < 24; i++) { const a = (i / 24) * Math.PI * 2, rr = S * (0.36 + r() * 0.08); pts.push([S / 2 + Math.cos(a) * rr, S / 2 + Math.sin(a) * rr * 0.8]); }
  const path = (k) => { g.beginPath(); pts.forEach(([x, y], i) => { const px = S / 2 + (x - S / 2) * k, py = S / 2 + (y - S / 2) * k; i ? g.lineTo(px, py) : g.moveTo(px, py); }); g.closePath(); };
  // a ring of crumbled, lighter concrete around the break
  path(1.12); g.fillStyle = 'rgba(120,118,112,.55)'; g.fill();
  // the hole: dark, darkest under the lip (the walls in their own shadow), a little lighter
  // on the gravel at the bottom, so it reads as a few centimetres deep and not as a stain
  g.save();
  path(1.0); g.clip();
  const gr = g.createRadialGradient(S / 2, S / 2 + 6, 4, S / 2, S / 2, S * 0.42);
  gr.addColorStop(0, '#34312C'); gr.addColorStop(0.55, '#211F1C'); gr.addColorStop(0.85, '#0F0E0D'); gr.addColorStop(1, '#070707');
  g.fillStyle = gr; g.fillRect(0, 0, S, S);
  // the near wall in deeper shadow (a crescent along one side)
  g.globalAlpha = 0.6; g.fillStyle = '#000';
  g.beginPath(); g.ellipse(S / 2, S / 2 - S * 0.09, S * 0.36, S * 0.24, 0, Math.PI, 2 * Math.PI); g.fill();
  g.globalAlpha = 1;
  for (let i = 0; i < 140; i++) { const k = 55 + r() * 55; g.fillStyle = `rgba(${k},${k - 2},${k - 5},.45)`; const a = r() * 6.28, rr = r() * S * 0.26; g.fillRect(S / 2 + Math.cos(a) * rr, S / 2 + 10 + Math.sin(a) * rr * 0.7, 1.5 + r() * 3, 1.5 + r() * 3); }
  g.restore();
  // the broken lip catches the light on the far side
  g.strokeStyle = 'rgba(176,172,164,.55)'; g.lineWidth = 2.2;
  g.save(); g.beginPath(); g.rect(0, S / 2, S, S / 2); g.clip(); path(1.0); g.stroke(); g.restore();
  return tex(c);
}
