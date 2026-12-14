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
  const m = Math.min(s.n ?? s.t_ms.length, s.t_ms.length, speed.length);
  const xs = [];
  const ys = [];
  const flags = [];
  for (let i = 0; i < m; i++) {                  // a null (non-finite in the record) is left out
    if (!isNum(s.t_ms[i]) || !isNum(speed[i])) continue;
    xs.push((s.t_ms[i] - r.time_zero_ms) / 1000);
    ys.push(speed[i]);
    flags.push(brake[i] ? 1 : 0);
  }
  const n = xs.length;
  if (n <= 0) return null;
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

/* ---------------- record format v3 keys (edr-verify -j) ----------------
 * Newer edr-verify prints complete_file, airbag_lamp, time_to_deploy_ms and
 * every pre10 field, and null for a value that is not a finite number. Older
 * output has none of them: each helper says null for "not in this readout". */

export const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** Part 563 "complete file recorded": the record's own key, else its phase. */
export function completeFile(r) {
  if (!r) return null;
  if (typeof r.complete_file === 'boolean') return { value: r.complete_file, from: 'record' };
  if (r.phase === 'full') return { value: true, from: 'phase' };
  if (r.phase === 'pre') return { value: false, from: 'phase' };
  return null;
}

/** The files stored for one event, phase 1 first. */
export function eventFiles(records, seq) {
  return (records || []).filter((x) => String(x.seq) === String(seq))
    .sort((a, b) => (a.phase === 'pre' ? 0 : 1) - (b.phase === 'pre' ? 0 : 1));
}

/** A phase-1 file whose event has no phase-2 file: power was lost mid-crash, kept as evidence. */
export function incompleteEvent(r, records) {
  return !!r && r.phase === 'pre' && !eventFiles(records, r.seq).some((x) => x.phase === 'full');
}

/** A pre[] field at -1.0 s (100 samples before time zero at 100 Hz), as Part 563
 *  asks for belt and airbag lamp. Accepts a scalar key on the record too.
 *  Returns { value, at } or null when the readout doesn't have it. */
export function atMinusOne(r, field) {
  if (!r) return null;
  if (r[field] != null && !Array.isArray(r[field]) && typeof r[field] !== 'object') return { value: r[field], at: 'record' };
  const p = r.pre;
  const a = p && p[field];
  if (!Array.isArray(a)) return null;
  const n = Math.min(p.n ?? a.length, a.length);
  if (n <= 0) return null;
  if (n > 100 && a[n - 101] != null) return { value: a[n - 101], at: '-1.0 s' };
  return a[n - 1] != null ? { value: a[n - 1], at: 'time zero' } : null;
}

/** Index of the sample at time zero in pre[] (the last one with t_ms <= time_zero_ms). */
export function zeroAt(r) {
  const t = r && r.pre && r.pre.t_ms;
  if (!Array.isArray(t) || !t.length) return -1;
  let z = t.length - 1;
  while (z > 0 && isNum(t[z]) && t[z] > r.time_zero_ms) z--;
  return z;
}

/** Keep the points where both x and y are numbers (a null y is a gap in the record). */
export function finitePoints(xs, ys, ...more) {
  const keep = [];
  for (let i = 0; i < Math.min(xs.length, ys.length); i++) if (isNum(xs[i]) && isNum(ys[i])) keep.push(i);
  return [keep.map((i) => xs[i]), keep.map((i) => ys[i]), ...more.map((a) => keep.map((i) => (a ? a[i] : undefined)))];
}

/** The recorder's per-tick deadline counters from telemetry (counts only).
 *  on time = total - late - missed. null when the recorder doesn't send them. */
export function tickCounts(rec) {
  if (!rec || !isNum(rec.ticks_total)) return null;
  const late = (isNum(rec.ticks_late) ? rec.ticks_late : 0) + (isNum(rec.ticks_missed) ? rec.ticks_missed : 0);
  return { total: rec.ticks_total, late, onTime: Math.max(0, rec.ticks_total - late) };
}
