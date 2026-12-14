/* One event can seal two files. The shelf keeps both; a sequence number
 * picks the phase-2 file when it exists.
 * SPDX-License-Identifier: Apache-2.0 */

export function recordKey(r) {
  return r.file || `${r.seq}:${r.phase || ''}`;
}

export function isErased(r) {
  return !!r && r.erased === true;
}

export function phaseLabel(r) {
  if (r.phase === 'pre') return 'phase 1';
  if (r.phase === 'full') return 'phase 2';
  return '';
}

/* Exact file wins. A sequence number prefers the full record of that event. */
export function pickRecord(records, id) {
  const list = records || [];
  const byFile = list.find((r) => r.file === id || recordKey(r) === id || `${r.seq}:${r.phase || ''}` === id);
  if (byFile) return byFile;
  const same = list.filter((r) => r.seq === id || String(r.seq) === String(id));
  return same.find((r) => r.phase === 'full') || same[same.length - 1] || null;
}

/* Speed series for the 10 Hz window. Times are seconds from time zero.
 * Returns null when the record has no pre10 samples. */
export function pre10Series(r) {
  const s = r && r.pre10;
  if (!s || !Array.isArray(s.t_ms) || r.time_zero_ms == null) return null;
  const speed = Array.isArray(s.speed_kmh) ? s.speed_kmh : [];
  const brake = Array.isArray(s.brake_on) ? s.brake_on : [];
  const n = Math.min(s.n ?? s.t_ms.length, s.t_ms.length, speed.length);
  if (n <= 0) return null;
  const xs = [];
  const ys = [];
  const flags = [];
  for (let i = 0; i < n; i++) {
    xs.push((s.t_ms[i] - r.time_zero_ms) / 1000);
    ys.push(speed[i]);
    flags.push(brake[i] ? 1 : 0);
  }
  const x1 = Math.max(xs[n - 1], 0);
  const ticks = [];
  for (let t = Math.ceil(xs[0] / 5 - 1e-9) * 5; t <= 0.001; t += 5) ticks.push(t);
  if (ticks[ticks.length - 1] !== 0) ticks.push(0);
  const nearest = (t) => {
    let best = 0, bd = Infinity;
    for (let i = 0; i < n; i++) {
      const d = Math.abs(xs[i] - t);
      if (d < bd) { bd = d; best = i; }
    }
    return bd <= 0.15 ? best : -1;
  };
  const rows = [];
  for (let t = Math.ceil(xs[0] / 2 - 1e-9) * 2; t <= x1 + 1e-9; t += 2) {
    const i = nearest(t);
    if (i >= 0) rows.push({ t: xs[i], speed: ys[i], brake: flags[i] });
  }
  return { xs, ys, brake: flags, x: [xs[0], x1], ticks, rows };
}
