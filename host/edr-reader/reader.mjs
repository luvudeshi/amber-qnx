#!/usr/bin/env node
/*
 * Amber - AI reader: plain-English reconstruction of one verified EDR record,
 * where every sentence must cite the recorded data it came from.
 *
 *   node host/edr-reader/reader.mjs [--verify-cmd "<cmd printing edr-verify -j JSON>"]
 *                                   [--seq N] [--model qwen2.5:3b] [--ollama URL]
 *                                   [--out report.md] [--json] [--allow-unpinned]
 *
 * Pipeline:
 *   1. run edr-verify -j; refuse any record that did not verify, or any record when the
 *      signer key is not pinned (exit 2; --allow-unpinned overrides the latter)
 *   2. compute a fact table F1..Fn deterministically from the record
 *   3. ask a local model (Ollama) for 4-8 sentences, each citing fact ids
 *   4. citation checker: drop sentences with missing/unknown cites, numbers
 *      not found in their cited facts (unit, precision, before/after, left/right),
 *      yes/no statements that contradict the record, quantity or order words
 *      the cited facts do not use, or speculative wording; retry once,
 *      then fall back to a deterministic template narrative
 *   5. print a Markdown report (or --json)
 *
 * Exit: 0 ok (also when the model is unreachable: template narrative is used),
 *       2 record failed integrity verification or signer key not pinned, 1 other errors.
 *
 * Node built-ins and global fetch only.  SPDX-License-Identifier: Apache-2.0
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
export const DEFAULT_VERIFY_CMD =
  `${shq(path.join(REPO, 'build/host/edr-verify'))} -d ${shq(path.join(REPO, 'build/host/edr'))} -j`;
const DEFAULT_MODEL = 'qwen2.5:3b';
const DEFAULT_OLLAMA = process.env.OLLAMA_URL || 'http://127.0.0.1:11434';

/* ------------------------------------------------------------------ */
/* formatting helpers                                                  */
/* ------------------------------------------------------------------ */
/* the dashboard's rounding (Number.prototype.toFixed on the magnitude), so the
 * reconstruction and the investigation sheet always show the same digits. A value
 * edr-verify printed as -42.05 is stored as -42.0499... and shows as -42.0 in both,
 * as it does in the target's own printf output */
const round = (x, d) => {
  const r = Number(Math.abs(Number(x)).toFixed(d));
  return r === 0 ? 0 : Math.sign(x) * r;
};
const fmt = (x, d) => round(x, d).toFixed(d);
const UNIT_TEXT = { kmh: 'km/h', g: 'g', s: 's', ms: 'ms', pct: '%', deg: 'deg', hz: 'Hz', count: '' };
/**
 * One checkable number of a fact.
 *   signFree: a sentence may state the magnitude (delta-V, deceleration)
 *   rel:      for time offsets, 'before' or 'after' time zero (v is the magnitude)
 *   side:     for steering / lateral values, 'left' or 'right' (v keeps its sign, + = left)
 */
const num = (v, unit, dec, o = {}) =>
  ({ v: round(v, dec), unit, dec, signFree: !!o.signFree, rel: o.rel ?? null, side: o.side ?? null });
const before = (v, dec) => num(Math.abs(v), 's', dec, { rel: 'before' });
const show = (n) => `${fmt(n.v, n.dec)}${n.unit === 'pct' ? '%' : n.unit === 'count' ? '' : ' ' + UNIT_TEXT[n.unit]}`;

/* ------------------------------------------------------------------ */
/* 2. fact table                                                       */
/* ------------------------------------------------------------------ */
const EVENT_TYPES = { 1: 'longitudinal' };

/**
 * Build the fact table from one edr-verify JSON record (must have ok === true).
 * Every fact: { id, label, value (display string), numbers[], source, state? }.
 * `numbers` are the only figures a sentence citing this fact may use; `state`
 * holds the yes/no facts (belt, airbag flag, lock, brake, ABS, integrity,
 * steering side) in machine-checkable form.
 * Fact ids F1-F26 are stable and stay in this order. F27 and F28 are appended:
 * the commit phase, then the 10 Hz pre-crash window.
 *
 * meta: { key_pinned, others_failed: [{seq, status}] }
 */
export function computeFacts(rec, meta = {}) {
  const p = rec.pre;
  const n = p.n;
  const t = p.t_ms;
  const t0 = rec.time_zero_ms;
  const facts = [];
  const add = (label, value, numbers, source, state) =>
    facts.push({ id: `F${facts.length + 1}`, label, value, numbers, source, ...(state ? { state } : {}) });

  /* sample alignment: always via t_ms, never by assuming the buffer ends at time zero */
  const idxAt = (tt) => {
    let best = -1, bd = Infinity;
    for (let i = 0; i < n; i++) {
      const d = Math.abs(t[i] - tt);
      if (d < bd) { bd = d; best = i; }
    }
    return bd <= 5 ? best : -1;                 // within half a sample period
  };
  const i0 = idxAt(t0);
  if (i0 < 0) {
    /* never describe some other sample as "time zero" */
    const span = n ? `${t[0]}..${t[n - 1]} ms` : 'empty';
    throw new Error(`time zero (${t0} ms) is not inside the pre-crash data (samples ${span}); no reconstruction produced`);
  }
  const relS = (i) => (t[i] - t0) / 1000;        // seconds relative to time zero (negative = before)
  const src = (field, i) => `pre.${field}[${i}] (t_ms ${t[i]})`;
  const sideOf = (x, eps) => (x >= eps ? 'left' : x <= -eps ? 'right' : null);

  /* F1-F5: identity, integrity, flags */
  add('Record sequence number', String(rec.seq), [num(rec.seq, 'count', 0)], 'seq');
  {
    const pinned = meta.key_pinned === true;
    const others = Array.isArray(meta.others_failed) ? meta.others_failed : [];
    let value = pinned
      ? `${rec.status}: BLAKE2b hash, EdDSA signature${others.length ? '' : ' and hash chain'} verified by edr-verify; signer key pinned`
      : `${rec.status} against the key embedded in the record only: signer key NOT pinned, so authenticity is NOT established`;
    if (others.length) {
      value += `; WARNING: ${others.length} other record(s) in this store FAILED verification ` +
        `(${others.map((o) => `record ${o.seq}: ${o.status}`).join('; ')}), so the hash chain is only checked against a failed record`;
    }
    add('Integrity status', value, [], `status, ok, key_pinned${others.length ? ', failures' : ''}`,
        { integrity: pinned ? 'pass' : 'unpinned', othersFailed: others.length > 0 });
  }
  add('Event type', `${EVENT_TYPES[rec.event_type] || 'unknown'} (code ${rec.event_type})`,
      [num(rec.event_type, 'count', 0)], 'event_type');
  add('Ignition cycle', String(rec.ignition_cycle), [num(rec.ignition_cycle, 'count', 0)], 'ignition_cycle');
  add('Record locked / airbag deployment flag',
      `locked: ${rec.locked ? 'yes' : 'no'}; airbag deployment flag: ${rec.airbag ? 'set' : 'not set'}`,
      [], 'locked, airbag', { locked: !!rec.locked, airbag: !!rec.airbag });

  /* F6-F10: speeds */
  add('Speed at time zero', `${fmt(p.speed_kmh[i0], 1)} km/h`, [num(p.speed_kmh[i0], 'kmh', 1)], src('speed_kmh', i0));
  const iFirst = 0;
  {
    const i5 = idxAt(t0 - 5000);
    if (i5 >= 0) {
      add('Speed 5.0 s before time zero', `${fmt(p.speed_kmh[i5], 1)} km/h`,
          [before(5.0, 1), num(p.speed_kmh[i5], 'kmh', 1)], src('speed_kmh', i5));
    } else {
      /* the trigger fires up to 150 ms after time zero, so the 5 s buffer may start later than -5.0 s */
      const off = -relS(iFirst);
      add(`Speed at the earliest pre-crash sample (${fmt(off, 2)} s before time zero; 5.0 s point not in buffer)`,
          `${fmt(p.speed_kmh[iFirst], 1)} km/h`,
          [before(off, 2), num(p.speed_kmh[iFirst], 'kmh', 1)], src('speed_kmh', iFirst));
    }
  }
  for (const b of [2.5, 1.0, 0.5]) {
    const i = idxAt(t0 - b * 1000);
    add(`Speed ${fmt(b, 1)} s before time zero`, i >= 0 ? `${fmt(p.speed_kmh[i], 1)} km/h` : 'not in buffer',
        i >= 0 ? [before(b, 1), num(p.speed_kmh[i], 'kmh', 1)] : [],
        i >= 0 ? src('speed_kmh', i) : 'pre.t_ms');
  }

  /* F11-F14: delta-V */
  const dv = Array.isArray(rec.dv_kmh) ? rec.dv_kmh : [];
  const after = (v) => num(v, 'ms', 0, { rel: 'after' });
  if (dv.length) {
    add('Maximum longitudinal delta-V (negative = slowing)', `${fmt(rec.max_dv_kmh, 1)} km/h at ${rec.max_dv_time_ms} ms after time zero`,
        [num(rec.max_dv_kmh, 'kmh', 1, { signFree: true }), after(rec.max_dv_time_ms)], 'max_dv_kmh, max_dv_time_ms');
    add('Time of maximum delta-V', `${rec.max_dv_time_ms} ms after time zero` +
        (rec.max_dv_time_ms === (dv.length - 1) * 10 ? ` (last point of the ${(dv.length - 1) * 10} ms delta-V window)` : ''),
        [after(rec.max_dv_time_ms)], 'max_dv_time_ms');
  } else {
    add('Maximum longitudinal delta-V (negative = slowing)', 'not recorded (no delta-V data in the record)', [], 'dv_kmh');
    add('Time of maximum delta-V', 'not recorded (no delta-V data in the record)', [], 'dv_kmh');
  }
  for (const ms of [100, 250]) {
    const k = ms / 10;
    add(`Delta-V at ${ms} ms after time zero`, k < dv.length ? `${fmt(dv[k], 1)} km/h` : 'not recorded',
        k < dv.length ? [after(ms), num(dv[k], 'kmh', 1, { signFree: true })] : [], `dv_kmh[${k}]`);
  }

  /* F15-F18: braking */
  let bStart = -1, bEnd = -1;                    // latest continuous brake run at or before time zero
  for (let i = i0; i >= 0; i--) {
    if (p.brake_on[i]) { bEnd = i; break; }
  }
  if (bEnd >= 0) {
    bStart = bEnd;
    while (bStart > 0 && p.brake_on[bStart - 1]) bStart--;
  }
  const DEC_LABEL = 'Braking deceleration (mean over the latest brake run)';
  if (bStart < 0) {
    add('Service brake first applied', 'brake not applied in pre-crash data (up to time zero)', [], 'pre.brake_on',
        { brake: { ever: false, atT0: false, released: false, fromBufferStart: false } });
    add(DEC_LABEL, 'n/a (no braking)', [], 'pre.accel_long_g');
  } else {
    const onBefore = -relS(bStart);
    const fromBufferStart = bStart === 0;
    const released = bEnd < i0;
    const offBefore = released ? -relS(bEnd + 1) : null;
    let value = `${fmt(onBefore, 2)} s before time zero` +
      (fromBufferStart ? ' (already on at the start of the buffer)' : '');
    const nums = [before(onBefore, 2)];
    if (released) {
      value += `; released ${fmt(offBefore, 2)} s before time zero`;
      nums.push(before(offBefore, 2));
    } else value += '; still applied at time zero';
    add('Service brake first applied (latest continuous brake run)', value, nums,
        `pre.brake_on[${bStart}..${bEnd}] (t_ms ${t[bStart]}..${t[bEnd]})`,
        { brake: { ever: true, atT0: !released, released, fromBufferStart } });
    let sum = 0;
    for (let i = bStart; i <= bEnd; i++) sum += p.accel_long_g[i];
    const cnt = bEnd - bStart + 1;
    const mean = sum / cnt;
    const span = `from ${fmt(onBefore, 2)} s before time zero ` +
      (released ? `until release at ${fmt(offBefore, 2)} s before time zero` : 'to time zero');
    const spanNums = [before(onBefore, 2), ...(released ? [before(offBefore, 2)] : [])];
    if (round(mean, 2) < 0) {
      add(DEC_LABEL, `${fmt(-mean, 2)} g (${cnt} samples, ${span})`,
          [num(-mean, 'g', 2, { signFree: true }), num(cnt, 'count', 0), ...spanNums],
          `mean pre.accel_long_g[${bStart}..${bEnd}]`, { decel: true });
    } else {
      /* brake on but no net deceleration (sensor sign, or braking against throttle): do not call it deceleration */
      add(DEC_LABEL, `no net deceleration while braking (mean longitudinal acceleration +${fmt(mean, 2)} g, ${cnt} samples, ${span})`,
          [num(mean, 'g', 2), num(cnt, 'count', 0), ...spanNums],
          `mean pre.accel_long_g[${bStart}..${bEnd}]`, { decel: false, mean: round(mean, 2) });
    }
  }
  {
    let im = 0;
    for (let i = 0; i <= i0; i++) if (p.accel_long_g[i] < p.accel_long_g[im]) im = i;
    const a = p.accel_long_g[im];
    if (a < 0) {
      add('Peak longitudinal deceleration in pre-crash samples (up to time zero)',
          `${fmt(-a, 2)} g at ${fmt(-relS(im), 2)} s before time zero`,
          [num(-a, 'g', 2, { signFree: true }), before(-relS(im), 2)], src('accel_long_g', im));
    } else {
      add('Peak longitudinal deceleration in pre-crash samples (up to time zero)', 'none (no deceleration)', [], 'pre.accel_long_g');
    }
  }
  {
    if (p.abs_active[i0]) {
      let s = i0;
      while (s > 0 && p.abs_active[s - 1]) s--;
      add('ABS activity', `active at time zero; active continuously from ${fmt(-relS(s), 2)} s before time zero`,
          [before(-relS(s), 2)], `pre.abs_active[${s}..${i0}]`, { abs: { ever: true, atT0: true } });
    } else {
      let last = -1;
      for (let i = 0; i <= i0; i++) if (p.abs_active[i]) last = i;
      add('ABS activity', last < 0 ? 'not active in pre-crash data (up to time zero)'
          : `not active at time zero; last active ${fmt(-relS(last), 2)} s before time zero`,
          last < 0 ? [] : [before(-relS(last), 2)], 'pre.abs_active', { abs: { ever: last >= 0, atT0: false } });
    }
  }

  /* F19-F20: steering (+ = left) */
  const st0 = p.steering_deg[i0];
  const dir = (x) => (x > 0 ? 'left' : x < 0 ? 'right' : 'centred');
  const st0side = sideOf(st0, 0.05);
  add('Steering wheel angle at time zero (+ = left)', `${fmt(st0, 1)} deg${st0side ? ` (${st0side})` : ''}`,
      [num(st0, 'deg', 1, { side: st0side })], src('steering_deg', i0), { side: st0side });
  if (Math.abs(st0) >= 0.5) {
    let s = i0;
    while (s > 0 && Math.abs(p.steering_deg[s - 1]) >= 0.5 && Math.sign(p.steering_deg[s - 1]) === Math.sign(st0)) s--;
    add('Steering input began (start of the continuous same-direction steering run, |angle| >= 0.5 deg)',
        `${fmt(-relS(s), 2)} s before time zero (${fmt(p.steering_deg[s], 1)} deg ${dir(st0)})` +
        (s === 0 ? ' (already steering at the start of the buffer)' : ''),
        [before(-relS(s), 2), num(p.steering_deg[s], 'deg', 1, { side: dir(st0) })], `pre.steering_deg[${s}..${i0}]`,
        { side: dir(st0), fromBufferStart: s === 0 });
  } else {
    add('Steering input began', 'no steering input at time zero (|angle| < 0.5 deg)', [], src('steering_deg', i0));
  }

  /* F21-F22: throttle */
  {
    const i1 = idxAt(t0 - 1000);
    add('Throttle (accelerator pedal) 1.0 s before time zero', i1 >= 0 ? `${fmt(p.throttle_pct[i1], 1)}%` : 'not in buffer',
        i1 >= 0 ? [before(1.0, 1), num(p.throttle_pct[i1], 'pct', 1)] : [], i1 >= 0 ? src('throttle_pct', i1) : 'pre.t_ms');
    add('Throttle at time zero', `${fmt(p.throttle_pct[i0], 1)}%`, [num(p.throttle_pct[i0], 'pct', 1)], src('throttle_pct', i0));
  }

  /* F23-F24: occupant and lateral */
  add('Driver safety belt at time zero', p.belt_driver[i0] ? 'buckled' : 'unbuckled', [], src('belt_driver', i0),
      { belt: !!p.belt_driver[i0] });
  const lat = p.accel_lat_g[i0];
  const latSide = sideOf(lat, 0.005);
  add('Lateral acceleration at time zero (+ = left)', `${fmt(lat, 2)} g${latSide ? ` (${latSide})` : ''}`,
      [num(lat, 'g', 2, { side: latSide })], src('accel_lat_g', i0), { side: latSide });

  /* F25-F26: what the record covers */
  const preBefore = -relS(0), preAfter = relS(n - 1);
  add('Pre-crash data recorded', `${n} samples at 100 Hz (every 10 ms), from ${fmt(preBefore, 2)} s before to ` +
      `${fmt(Math.abs(preAfter), 2)} s ${preAfter >= 0 ? 'after' : 'before'} time zero`,
      [num(n, 'count', 0), num(100, 'hz', 0), num(10, 'ms', 0), before(preBefore, 2),
        num(Math.abs(preAfter), 's', 2, { rel: preAfter >= 0 ? 'after' : 'before' })], 'pre.n, pre.t_ms');
  if (dv.length) {
    add('Delta-V data recorded', `${dv.length} points, every 10 ms from 0 to ${(dv.length - 1) * 10} ms after time zero`,
        [num(dv.length, 'count', 0), num(10, 'ms', 0), num(0, 'ms', 0), after((dv.length - 1) * 10)], 'dv_kmh');
  } else {
    add('Delta-V data recorded', 'none: the record contains no delta-V points', [num(0, 'count', 0)], 'dv_kmh');
  }

  /* F27: which sealed file this table was built from. Appended so F1-F26 do not move. */
  if (rec.phase === 'full') add('Commit phase', 'phase 2', [num(2, 'count', 0)], 'phase');
  else if (rec.phase === 'pre') add('Commit phase', 'phase 1', [num(1, 'count', 0)], 'phase');
  else add('Commit phase', 'not recorded', [], 'phase');

  /* F28: the 20 s / 10 Hz window. A steady series steps by 100 ms; anything else is not called 10 Hz spacing. */
  {
    const s10 = rec.pre10;
    const t10 = s10 && Array.isArray(s10.t_ms) ? s10.t_ms : [];
    const n10 = Math.min(s10 && Number.isFinite(s10.n) ? s10.n : t10.length, t10.length);
    if (n10 <= 0) {
      add('10 Hz pre-crash window', 'none: no 10 Hz samples are in the record',
          [num(0, 'count', 0), num(10, 'hz', 0)], 'pre10');
    } else {
      let steady = true;
      for (let i = 1; i < n10; i++) if (t10[i] - t10[i - 1] !== 100) { steady = false; break; }
      const firstRel = (t10[0] - t0) / 1000;
      const lastRel = (t10[n10 - 1] - t0) / 1000;
      const place = (rel) => {
        const mag = Math.abs(rel);
        const word = rel >= 0 ? 'after' : 'before';
        return { text: `${fmt(mag, 2)} s ${word}`, num: num(mag, 's', 2, { rel: word }) };
      };
      const a = place(firstRel), b = place(lastRel);
      const span = `from ${a.text} to ${b.text} time zero`;
      const times = [a.num, b.num];
      if (steady && n10 > 1) {
        add('10 Hz pre-crash window', `${n10} samples at 10 Hz (every 100 ms), ${span}`,
            [num(n10, 'count', 0), num(10, 'hz', 0), num(100, 'ms', 0), ...times], 'pre10.n, pre10.t_ms');
      } else if (n10 === 1) {
        add('10 Hz pre-crash window', `1 sample, ${span}`,
            [num(1, 'count', 0), num(10, 'hz', 0), ...times], 'pre10.n, pre10.t_ms');
      } else {
        add('10 Hz pre-crash window', `${n10} samples, spacing is not 100 ms, ${span}`,
            [num(n10, 'count', 0), num(10, 'hz', 0), num(100, 'ms', 0), ...times], 'pre10.n, pre10.t_ms');
      }
    }
  }

  return facts;
}

/* ------------------------------------------------------------------ */
/* 4. citation checker                                                 */
/* ------------------------------------------------------------------ */
export const BANNED = [
  // fault / blame / cause
  [/\bfault/i, 'fault'], [/\bblame/i, 'blame'], [/\bcaus(e|ed|es|ing)\b/i, 'cause'], [/\bbecause\b/i, 'because'],
  [/\bdue to\b/i, 'due to'], [/\bresult(ed)? (of|from)\b/i, 'result of'], [/\bresponsib/i, 'responsible'],
  [/\bliab/i, 'liability'], [/\bnegligen/i, 'negligence'], [/\breckless/i, 'reckless'], [/\bcareless/i, 'careless'],
  [/\bspeeding\b/i, 'speeding'], [/\billegal/i, 'illegal'], [/\bviolat/i, 'violation'], [/\blimit/i, 'limit'],
  [/\btoo\s+(late|early|soon|fast|slow|slowly|hard|quick|quickly|close|little|much)\b/i, 'too late/fast'],
  [/\bfail(ed|s|ing)? to\b/i, 'failed to'], [/\bin time\b/i, 'in time'], [/\blate\b/i, 'late'],
  [/\b(insufficient|excessive|unsafe|safely|inadequate|improper|enough)\b/i, 'judgement'],
  // driver state
  [/\bdrunk/i, 'drunk'], [/\bintoxicat/i, 'intoxicated'], [/\balcohol/i, 'alcohol'], [/\bimpair/i, 'impaired'],
  [/\bdistract/i, 'distracted'], [/\b(phone|texting)\b/i, 'phone'], [/\b(asleep|drows|fatigue)/i, 'fatigue'],
  [/\bpanic/i, 'panic'],
  // injuries and occupant motion (the record has neither)
  [/\binjur/i, 'injury'], [/\bfatal/i, 'fatal'], [/\b(killed|death|died|dead)\b/i, 'death'], [/\bhurt\b/i, 'hurt'],
  [/\bwound/i, 'wound'],
  [/\b(thrown|throw|ejected|eject|flung|propelled|jolt\w*|lurch\w*|slam\w*|whiplash)\b/i, 'occupant motion'],
  [/\b(passengers?|occupants|people|persons?)\b/i, 'other occupants'],
  // environment
  [/\bweather/i, 'weather'], [/\brain/i, 'rain'], [/\bsnow/i, 'snow'], [/\bic[ey]\b/i, 'ice'], [/\bfog/i, 'fog'],
  [/\bwet\b/i, 'wet'], [/\bslippery/i, 'slippery'], [/\bglare\b/i, 'glare'], [/\b(night|dark)\b/i, 'night'],
  [/\broad (surface|condition)/i, 'road conditions'], [/\btraffic\b/i, 'traffic'],
  // other parties, collision partners and configurations (the record holds none of these)
  [/\b(other|another|second|lead|leading|oncoming|preceding|following|stopped|parked|stationary|slower|disabled)\s+(driver|vehicle|car|party|motorist)/i, 'other vehicle'],
  [/\b(cars?|vehicles|motorist|motorcycl\w*|bus|van|suv|lorry|trucks?)\b/i, 'other vehicle'],
  [/\bpedestrian/i, 'pedestrian'], [/\bcyclist/i, 'cyclist'], [/\b(deer|animal)/i, 'animal'],
  [/\b(struck|strike|strikes|striking|hit|hits|hitting|collid\w*|collision\w*|impact\w*|crash(ed|es|ing)?\s+(into|with)|rear-?end\w*|head-?on|side-?swip\w*|t-?bon\w*)\b/i, 'impact / collision'],
  [/\b(barrier|wall|tree|pole|guard-?rail|curb|kerb|obstacle|object|debris|ditch|embankment)s?\b/i, 'object'],
  [/\b(ahead|in front|behind)\b/i, 'position of others'],
  [/\b(stopped|stationary|parked|halt(ed)?|came to (a )?(stop|rest))\b/i, 'stopped'],
  // intent and hedging
  [/\bshould have\b/i, 'should have'], [/\bcould have\b/i, 'could have'], [/\bwould have\b/i, 'would have'],
  [/\bmust have\b/i, 'must have'], [/\b(may|might) have\b/i, 'may have'], [/\blikely\b/i, 'likely'],
  [/\bprobabl/i, 'probably'], [/\bpossibl/i, 'possibly'], [/\bpresumabl/i, 'presumably'], [/\bperhaps\b/i, 'perhaps'],
  [/\bapparently\b/i, 'apparently'], [/\bseem/i, 'seems'], [/\bsuggest/i, 'suggests'], [/\bindicat/i, 'indicating'],
  [/\bconsistent with\b/i, 'consistent with'], [/\bimpl(y|ies|ied)\b/i, 'implies'],
  // value judgements and manoeuvres not in the data
  [/\b(significant|critical|severe|violent|dangerous|aggressive|emergency|evasive|sudden)/i, 'value judgement'],
  [/\b(hard(er|ly)?|harsh\w*|heav(y|ily)|abrupt\w*|rapid\w*|quick\w*|sharp\w*|swerv\w*|jerk\w*|skid\w*|spun|spin\w*|manoeuv\w*|maneuv\w*|strong\w*|brief\w*|gentl[ey]\w*|slight\w*|mild\w*|moderate\w*|full|fully|lost control|loss of control)\b/i, 'value judgement'],
  [/\btried to\b/i, 'tried to'], [/\battempt/i, 'attempt'], [/\bin order to\b/i, 'in order to'], [/\bavoid/i, 'avoid'],
  [/\bintend/i, 'intended'], [/\bdeliberat/i, 'deliberately'], [/\breact/i, 'reaction'],
];

/* recognised units; a number followed by any other unit-like word is rejected */
const UNIT_RE = String.raw`(?:\s*-?\s*(km\s*\/\s*h(?:r|our)?|kmh|kph|kmph|km\s+(?:per|an|a)\s+hour|kilomet(?:er|re)s?\s*(?:\/\s*h(?:our)?|(?:per|an|a)\s+hour)|milliseconds?|millisecs?|msecs?|ms|seconds?|secs?|s|g's|gs|g|percent|per\s*cent|pct|%|degrees?|deg|°|hertz|hz|(?:samples?\s+)?per\s+second)(?![a-z0-9]))?`;
const NUM_RE = new RegExp(String.raw`(^|[^\w.])([-−–+]\s?)?(\d+(?:\.\d+)?|\.\d+)` + UNIT_RE, 'gi');
const UNKNOWN_UNIT_RE = /^\s*-?\s*(mph|mi\s*\/\s*h|mi|miles?|m\s*\/\s*s\S*|mps|m|metres?|meters?|km|kilomet\w*|ft|feet|foot|fps|knots?|kn|kts?|mins?|minutes?|h|hrs?|hours?|rpm|psi|kg|lbs?|pounds?|newtons?|cm|mm|yards?|yd|g-?force)(?![a-z])/i;
const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const WORDS = Object.fromEntries([...ONES.map((w, i) => [w, i]), ...TENS.map((w, i) => [w, 20 + 10 * i])]);
/* longest alternatives first, whole words only, tens-ones compounds ("forty-two"), and words
 * that are numbers but not parsed here (hundred, thousand, half, ...) */
const WORD_RE = new RegExp(String.raw`\b(?:(${TENS.join('|')})[-\s](${ONES.slice(1, 10).join('|')})|(${[...TENS, ...ONES].join('|')})|` +
  String.raw`(hundreds?|thousands?|millions?|dozens?|half|halves|quarters?|twice|thrice|single|double|triple))\b` + UNIT_RE, 'gi');

function unitOf(u) {
  if (!u) return null;
  u = u.toLowerCase().replace(/\s+/g, ' ');
  if (/^(km|kph|kilomet)/.test(u)) return 'kmh';
  if (/^(ms|msec|millisec)/.test(u)) return 'ms';
  if (/^(s|sec|second)/.test(u)) return 's';
  if (/^(g|gs|g's)$/.test(u)) return 'g';
  if (/^(%|percent|per ?cent|pct)/.test(u)) return 'pct';
  if (/^(deg|degree|°)/.test(u)) return 'deg';
  if (/^(hz|hertz|samples? per second|per second)/.test(u)) return 'hz';
  return null;
}

/** Strip citation markers and regulatory references that are not data. */
function scrub(text) {
  return text
    .replace(/\[\s*F\d+(?:\s*[,;]\s*F?\d+)*\s*\]/gi, ' ')
    .replace(/\bF\d+\b/g, ' ')
    .replace(/\b(?:US\s+)?49\s+CFR(?:\s+Part)?(?:\s+563)?\b/gi, ' ')
    .replace(/\bPart\s+563\b/gi, ' ');
}

/* clauses: split on , ; : and the conjunctions that join two statements */
const CLAUSE_SPLIT = /[,;:]|\s(?:and|with|while|then|but|whereas|although|though)\s/gi;
function clausesOf(s) {
  const out = [];
  let start = 0, m;
  CLAUSE_SPLIT.lastIndex = 0;
  while ((m = CLAUSE_SPLIT.exec(s))) {
    out.push({ start, end: m.index, text: s.slice(start, m.index) });
    start = m.index + m[0].length;
  }
  out.push({ start, end: s.length, text: s.slice(start) });
  return out;
}

const SIDE_RE = /\b(left|right)(?:wards?)?\b/gi;
const REL_AFTER_RE = /^\s*\)?\s*(before|prior to|earlier|ahead of|preceding|after|following|later|past|into|beyond)\b/i;
const REL_BEFORE_RE = /\b(before|prior to|after|following)\s*$/i;
const relWord = (w) => (/^(before|prior|earlier|ahead|preceding)/i.test(w) ? 'before' : 'after');

/**
 * Extract every number from a sentence (citation ids and "Part 563" removed).
 * Each: { raw, x, dec, unit, at, end, clause, neg, plus, word, unknownUnit, rel, side }
 *   rel  - 'before' / 'after' from the word next to a time, or 'before' for a negative time;
 *          'conflict' for e.g. "-0.5 s after"
 *   side - nearest left/right word in the same clause
 */
export function extractNumbers(text) {
  const s = scrub(String(text));
  const cl = clausesOf(s);
  const clauseAt = (pos) => cl.findIndex((c) => pos >= c.start && pos <= c.end);
  const out = [];
  let m;
  NUM_RE.lastIndex = 0;
  while ((m = NUM_RE.exec(s))) {
    const raw = m[3];
    const sign = m[2] ? m[2].trim() : '';
    const neg = sign !== '' && sign !== '+';
    const at = m.index + m[1].length, end = m.index + m[0].length;
    const unknown = m[4] ? null : (s.slice(end).match(UNKNOWN_UNIT_RE) || [])[1] || null;
    out.push({ raw: (neg ? '-' : sign === '+' ? '+' : '') + raw + (m[4] ? ' ' + m[4] : ''), x: (neg ? -1 : 1) * Number(raw),
      dec: raw.includes('.') ? raw.split('.')[1].length : 0, unit: unitOf(m[4]), at, end, neg, plus: sign === '+',
      word: false, unknownUnit: unknown });
  }
  WORD_RE.lastIndex = 0;
  const sw = s.replace(/\btime([- ])zero\b/gi, 'time$1____');   // "time zero" is a name, not a number
  while ((m = WORD_RE.exec(sw))) {
    const w = (m[3] || '').toLowerCase();
    const x = m[1] ? WORDS[m[1].toLowerCase()] + WORDS[m[2].toLowerCase()] : w ? WORDS[w] : NaN;
    out.push({ raw: m[0].trim(), x, dec: 0, unit: unitOf(m[5]), at: m.index, end: m.index + m[0].length,
      neg: false, plus: false, word: true, unknownUnit: null, parsed: !m[4] });
  }
  out.sort((a, b) => a.at - b.at);
  /* "from 0 to 250 ms", "between 0.93 and 0.30 s": a bare number takes the unit of the next one */
  for (let i = out.length - 2; i >= 0; i--) {
    const a = out[i], b = out[i + 1];
    if (!a.unit && !a.word && b.unit && !a.unknownUnit && /^\s*(?:to|and|or|-|–)\s*$/.test(s.slice(a.end, b.at))) a.unit = b.unit;
  }
  for (const x of out) {
    x.clause = clauseAt(x.at);
    const c = cl[x.clause] || { start: 0, end: s.length };
    if (x.unit === 's' || x.unit === 'ms') {
      const after = s.slice(x.end, c.end).match(REL_AFTER_RE);
      const prev = s.slice(c.start, x.at).match(REL_BEFORE_RE);
      const w = after ? relWord(after[1]) : prev ? relWord(prev[1]) : null;
      x.rel = x.neg ? (w === 'after' ? 'conflict' : 'before') : w;
    } else x.rel = null;
    let side = null, bd = Infinity, sm;
    const ctext = s.slice(c.start, c.end);
    SIDE_RE.lastIndex = 0;
    while ((sm = SIDE_RE.exec(ctext))) {
      const pos = c.start + sm.index;
      const d = pos >= x.end ? pos - x.end : x.at - pos;
      if (d < bd) { bd = d; side = sm[1].toLowerCase(); }
    }
    x.side = side;
  }
  /* a range "0 to 250 ms after" shares the direction of its end */
  for (let i = out.length - 2; i >= 0; i--) {
    const a = out[i], b = out[i + 1];
    if (a.unit === b.unit && (a.unit === 's' || a.unit === 'ms') && !a.rel && b.rel && b.rel !== 'conflict' &&
        /^\s*(?:to|and|-|–)\s*$/.test(s.slice(a.end, b.at))) a.rel = b.rel;
  }
  return out;
}

/** Does sentence number `n` match fact number `f` at the precision shown? */
export function numberMatches(n, f) {
  if (n.word && (!n.unit || n.parsed === false)) return false;
  if (n.unknownUnit) return false;
  let x = n.x, k = n.dec, v = f.v;
  if (!n.unit) {
    if (f.unit !== 'count') return false;        // a bare number can only be a count
  } else if (n.unit === 's' && f.unit === 'ms') { x *= 1000; k = Math.max(0, k - 3); }
  else if (n.unit === 'ms' && f.unit === 's') { x /= 1000; k += 3; }
  else if (n.unit !== f.unit) return false;
  if (f.unit === 's' || f.unit === 'ms') {
    /* time offsets: magnitude, plus a before/after word (or a minus sign) that must agree */
    if (n.rel === 'conflict') return false;
    if (n.rel && f.rel && n.rel !== f.rel) return false;
    if (n.rel && !f.rel && f.v !== 0) return false;   // a period/duration is not "before/after time zero"
    x = Math.abs(x); v = Math.abs(v);
  } else if (f.unit === 'deg' || (f.unit === 'g' && f.side !== null)) {
    /* steering / lateral: + = left. A left/right word must agree; an unsigned value with an
     * agreeing word is a magnitude; otherwise the sign is compared as written */
    if (n.side && f.side && n.side !== f.side) return false;
    if (n.side && !f.side && Math.abs(f.v) > 0) return false;
    if (n.side && n.side === f.side && !n.neg && !n.plus) { x = Math.abs(x); v = Math.abs(v); }
  } else if (f.signFree && !n.plus) {
    x = Math.abs(x); v = Math.abs(v);
  }
  if (k < f.dec - 1) return false;               // may drop at most one displayed decimal
  /* more decimals than the fact shows: only trailing zeros (no invented digits) */
  if (k > f.dec && Math.abs(x - round(x, f.dec)) > 1e-9 * Math.max(1, Math.abs(x))) return false;
  const tol = 0.5 * 10 ** -Math.min(k, f.dec) + 1e-9;
  return Math.abs(x - v) <= tol;
}

const VALUE_UNITS = new Set(['kmh', 'g', 'deg', 'pct']);
const T0_RE = /\b(?:at|until|by|on|upon)\s+(?:the\s+)?(?:moment\s+of\s+|instant\s+of\s+)?time[- ]zero\b|\btime[- ]zero\s+(?:speed|value|angle|reading|throttle|steering|acceleration)/i;
const isTime = (x) => x.unit === 's' || x.unit === 'ms';

/**
 * Pairing check, per clause (split on , ; : and/with/while/then/but):
 *  - each time (s/ms) is paired with the nearest measured value (km/h, g, deg, %)
 *    in the clause, and ONE cited fact must hold both: "76.0 km/h 2.5 s before
 *    time zero" fails when 76.0 km/h is the -0.5 s speed. A duration with no
 *    before/after word that a cited value-less fact holds on its own ("after
 *    braking for 0.93 s") is not paired;
 *  - in a clause with no paired time, the value nearest to "at/until/by time
 *    zero" (or "time-zero speed") must come from a cited "... at time zero" fact.
 */
export function pairingReasons(text, citedFacts) {
  const reasons = [];
  const all = extractNumbers(text);
  const nClauses = all.length ? Math.max(...all.map((x) => x.clause)) + 1 : 0;
  const cl = clausesOf(scrub(String(text)));
  const nearest = (list, pos) => list.reduce((a, b) => (Math.abs(b.at - pos) < Math.abs(a.at - pos) ? b : a));
  const holds = (f, x) => f.numbers.some((fn) => numberMatches(x, fn));
  for (let ci = 0; ci < Math.max(nClauses, cl.length); ci++) {
    const nums = all.filter((x) => x.clause === ci);
    const values = nums.filter((x) => VALUE_UNITS.has(x.unit));
    if (!values.length) continue;
    const times = nums.filter(isTime).filter((tt) => !(!tt.rel &&
      citedFacts.some((f) => holds(f, tt) && !f.numbers.some((fn) => VALUE_UNITS.has(fn.unit)))));
    for (const tt of times) {
      const v = nearest(values, tt.at);
      if (!citedFacts.some((f) => holds(f, v) && holds(f, tt))) {
        reasons.push(`"${v.raw}" is stated at "${tt.raw}", but no cited fact gives that value at that time`);
      }
    }
    const m = times.length || !cl[ci] ? null : T0_RE.exec(cl[ci].text);
    if (m) {
      const v = nearest(values, cl[ci].start + m.index);
      if (!citedFacts.some((f) => holds(f, v) && /\bat time zero\b/i.test(f.label))) {
        reasons.push(`"${v.raw}" is stated at time zero, but no cited fact gives that value at time zero`);
      }
    }
  }
  return reasons;
}

/**
 * Trend check. Vehicle speed: a sentence that says speed decreased/increased
 * must cite at least two speed facts, and the earliest and latest of them (by
 * time relative to time zero) must change in the stated direction.
 * Delta-V: a negative (slowing) delta-V may not be described as a gain.
 */
const DOWN_RE = /\b(decreas|dropp|drop|fell|fall|slow|reduc|declin)/i;
const UP_RE = /\b(increas|rose|rise|rising|accelerated|climb|grew|sped up)/i;
const GAIN_RE = /\b(gain\w*|increas\w*|sped up|speed(?:ed)? up|faster|accelerated|rose|rising|grew|climb\w*)\b/i;
export function trendReasons(text, citedFacts) {
  const s = scrub(String(text));
  const reasons = [];
  const dvNeg = citedFacts.some((f) => /delta-V/i.test(f.label) && f.numbers.some((x) => x.unit === 'kmh' && x.v < 0));
  if (dvNeg && GAIN_RE.test(s)) reasons.push('describes a negative (slowing) delta-V as a gain or increase in speed');
  const down = DOWN_RE.test(s), up = UP_RE.test(s);
  if (!down && !up) return reasons;
  const speeds = citedFacts.filter((f) => /^Speed\b/.test(f.label) && f.numbers.some((x) => x.unit === 'kmh'))
    .map((f) => {
      const off = f.numbers.find((x) => x.unit === 's');
      return { id: f.id, t: off ? -Math.abs(off.v) : 0, v: f.numbers.find((x) => x.unit === 'kmh').v };
    })
    .sort((a, b) => a.t - b.t);
  if (!speeds.length) return reasons;
  if (speeds.length < 2) return [...reasons, `states a speed ${down ? 'decrease' : 'increase'} but cites only one speed fact (${speeds[0].id})`];
  const first = speeds[0], last = speeds[speeds.length - 1];
  if (down && !(last.v < first.v)) reasons.push(`states a speed decrease, but cited speeds go from ${first.v} (${first.id}) to ${last.v} (${last.id})`);
  if (up && !(last.v > first.v)) reasons.push(`states a speed increase, but cited speeds go from ${first.v} (${first.id}) to ${last.v} (${last.id})`);
  return reasons;
}

/* ---- yes/no facts: belt, airbag flag, lock, ABS, brake, integrity ---- */
const NEG_RE = /\b(?:not|no|never|without|none|neither|nor|cannot)\b|n['’]t\b|\bun(?:buckled|belted|fastened|locked|set|applied|verified|deployed|restrained|engaged|signed|activated|authenticated)\b|\b(?:inactive|disengaged|deactivated|absent|off)\b/gi;
const FAIL_RE = /\b(?:fail\w*|invalid\w*|tamper\w*|altered|alteration|corrupt\w*|forg\w*|inauthentic|untrust\w*|mismatch\w*|broken|bad)\b/gi;
const count = (re, s) => (s.match(re) || []).length;
const TOPICS = [
  { key: 'belt', st: 'belt', re: /\b(?:seat-?\s?belts?|belts?|belted|unbelted|buckl\w*|unbuckl\w*|restrain\w*|unrestrain\w*|harness\w*|fasten\w*|unfasten\w*)\b/i,
    fact: (f) => f.state?.belt !== undefined, what: 'driver safety belt' },
  { key: 'airbag', st: 'airbag', re: /\bair\s?-?bags?\b/i, fact: (f) => f.state?.airbag !== undefined, what: 'airbag deployment flag' },
  { key: 'locked', st: 'locked', re: /(?<!anti[- ]?)\b(?:un)?lock(?:ed|s|ing)?\b/i, fact: (f) => f.state?.locked !== undefined, what: 'record lock' },
  { key: 'abs', st: 'abs', re: /\bABS\b|\banti-?\s?lock/i, fact: (f) => f.state?.abs !== undefined, what: 'ABS activity' },
  { key: 'brake', st: 'brake', re: /\bbrak\w*/i, fact: (f) => f.state?.brake !== undefined || /^Braking deceleration/.test(f.label), what: 'service brake' },
  { key: 'integrity', st: 'integrity', re: /\b(?:integrity|verif\w*|unverif\w*|valid\w*|invalid\w*|authentic\w*|inauthentic|tamper\w*|untamper\w*|altered|alteration|corrupt\w*|signature|signed|unsigned|hash\w*|chain|forg\w*|genuine|trust\w*|untrust\w*|intact|pass(?:ed|es)?|fail\w*)\b/i,
    fact: (f) => f.state?.integrity !== undefined, what: 'integrity status' },
];
/* verbs that carry a yes/no claim on their own: a clause like "and was still applied at time
 * zero" continues the topic of the clause before it */
const STATE_VERB_RE = /\b(applied|released|engaged|active|activated|buckled|unbuckled|belted|unbelted|fastened|unfastened|worn|wearing|wore|used|pressed|braked|set|locked|unlocked|deployed|verified|valid|passed|failed|intact|authentic|altered|tampered)\b/i;

function stateReasons(text, citedFacts, allFacts) {
  const reasons = [];
  const s = scrub(String(text)).replace(/\banti-?\s?lock\s+brak\w*(\s+system)?/gi, 'ABS');
  const cl = clausesOf(s);
  const find = (t) => allFacts.find((f) => f.state?.[t.st] !== undefined);
  let prev = [];
  for (const c of cl) {
    let topics = TOPICS.filter((t) => t.re.test(c.text));
    if (!topics.length && STATE_VERB_RE.test(c.text)) topics = prev;
    if (topics.length) prev = topics;
    const neg = count(NEG_RE, c.text) % 2 === 1;
    const claim = neg || STATE_VERB_RE.test(c.text) || count(FAIL_RE, c.text) > 0;
    const atT0 = /\bat\s+(?:the\s+)?time[- ]zero\b/i.test(c.text);
    const global = /\b(any|all|ever|throughout|entire|whole|at no)\b/i.test(c.text);
    for (const tp of topics) {
      const f = find(tp);
      if (!f) continue;
      const st = f.state;
      const say = (why) => reasons.push(`${tp.what}: ${why} [record: ${f.value}]`);
      if (tp.key === 'airbag' && !/\bflag\b/i.test(c.text)) {
        say('the record holds only the airbag deployment flag; state "flag set" or "flag not set"');
        continue;
      }
      if (!claim) continue;
      if (tp.key === 'belt') {
        if (neg === st.belt) say(`sentence says ${neg ? 'not buckled' : 'buckled'}`);
      } else if (tp.key === 'airbag') {
        if (neg === st.airbag) say(`sentence says the flag is ${neg ? 'not set' : 'set'}`);
      } else if (tp.key === 'locked') {
        if (neg === st.locked) say(`sentence says the record is ${neg ? 'not locked' : 'locked'}`);
      } else if (tp.key === 'abs') {
        const a = st.abs;
        if (neg && a.ever && (a.atT0 || !atT0 || global)) say('sentence says ABS was not active');
        if (!neg && (!a.ever || (atT0 && !a.atT0))) say('sentence says ABS was active');
      } else if (tp.key === 'brake') {
        const b = st.brake;
        const rel = /\breleas\w*/i.test(c.text);
        if (rel && !b.released) say('sentence says the brake was released');
        else if (neg && b.ever && (b.atT0 || !atT0 || global)) say('sentence says the brake was not applied');
        else if (!neg && !rel && (!b.ever || (atT0 && !b.atT0))) say(`sentence says the brake was applied${atT0 ? ' at time zero' : ''}`);
      } else if (tp.key === 'integrity') {
        const bad = (count(NEG_RE, c.text) + count(FAIL_RE, c.text)) % 2 === 1;
        const others = /\b(other|another|previous|predecessor|earlier)\b/i.test(c.text);
        if (bad && !(st.othersFailed && others) && !(st.integrity === 'unpinned' && /\b(pinned|established)\b/i.test(c.text))) {
          say('sentence says the record failed or was altered');
        }
        if (!bad && st.integrity === 'unpinned' && /\b(authentic\w*|genuine|trust\w*|untamper\w*|tamper\w*|altered|forg\w*|intact|integrity|hash chain|chain)\b/i.test(c.text)) {
          say('signer key not pinned: authenticity is not established');
        }
        if (!bad && st.othersFailed && /\bchain\b/i.test(c.text)) say('another record in the store failed, so the hash chain is not verified');
      }
    }
  }
  /* a yes/no topic may only be stated when its fact is cited */
  for (const tp of TOPICS) {
    if (tp.re.test(s) && !citedFacts.some(tp.fact)) {
      const f = find(tp);
      reasons.push(`mentions the ${tp.what} without citing ${f ? f.id : 'its fact'}`);
    }
  }
  /* left / right must agree with the cited steering / lateral facts */
  for (const c of cl) {
    const words = [...c.text.matchAll(SIDE_RE)].map((m) => m[1].toLowerCase());
    if (!words.length) continue;
    let rel = citedFacts.filter((f) => f.state && 'side' in f.state);
    if (/\bsteer|\bwheel\b/i.test(c.text)) rel = rel.filter((f) => /^Steering/.test(f.label));
    else if (/\blateral\b/i.test(c.text)) rel = rel.filter((f) => /^Lateral/.test(f.label));
    for (const w of new Set(words)) {
      if (!rel.some((f) => f.state.side === w)) {
        reasons.push(`says "${w}", but no cited steering/lateral fact gives that direction` +
          (rel.length ? ` [${rel.map((f) => `${f.id}: ${f.value}`).join('; ')}]` : ''));
      }
    }
  }
  return reasons;
}

/* ---- words that name a specific quantity or an order ---- */
const CLAIMS = [
  [/\b(?:peak\w*|maximum|max|highest|greatest|largest|top)\b/i, /\b(?:peak|maximum)\b/i, 'peak/maximum'],
  [/\b(?:minimum|min|lowest|least|smallest)\b/i, /\b(?:minimum|lowest)\b/i, 'minimum'],
  [/\b(?:mean|average\w*|averaging)\b/i, /\bmean\b/i, 'mean'],
  [/\blatest\b/i, /\blatest\b/i, 'latest'],
  [/\b(?:earliest|initial\w*)\b/i, /\bearliest\b|start of the buffer/i, 'earliest'],
  [/\bfirst\b(?!\s+\d)/i, /\bfirst\b|start of the buffer/i, 'first'],
  [/\b(?:last|final\w*)\b/i, /\blast\b|\bfinal\b/i, 'last'],
  [/\b(?:remain\w*|stayed|held|maintain\w*|continu\w*|still|sustain\w*)\b/i, /\bstill\b|continu/i, 'continued'],
  [/\b(?:range|ranged|ranging|constant\w*|steady|steadily|unchanged|stable|throughout|entire|whole|always|consistent\w*)\b/i, null, 'range/constant'],
];
const QUANTITIES = [
  [/\bdelta-?\s?v\b|\b(?:velocity|speed)\s+(?:change|reduction|loss)\b|\b(?:change|reduction|loss)\s+(?:in|of)\s+(?:velocity|speed)\b/gi, /delta-V/i, 'kmh', 'delta-V'],
  [/(?<!(?:change|reduction|loss)\s+(?:in|of)\s+)\b(?:speed|travell?ing|velocity|moving)\b(?!\s+(?:change|reduction|loss))/gi, /^Speed/, 'kmh', 'speed'],
  [/\blateral\b/gi, /^Lateral/, 'g', 'lateral acceleration'],
  [/\bdecelerat\w*|\bbraking\b/gi, /decelerat/i, 'g', 'deceleration'],
  [/\bthrottle\b|\baccelerator\b/gi, /^Throttle/, 'pct', 'throttle'],
  [/\bsteer\w*|\bwheel angle\b/gi, /^Steering/, 'deg', 'steering'],
];
const BEFORE_T0_RE = /\b(?:before|prior to|ahead of|preceding)\s+(?:the\s+)?time[- ]zero\b/i;
const AFTER_T0_RE = /\b(?:after|following|later than|past)\s+(?:the\s+)?time[- ]zero\b/i;

function meaningReasons(text, citedFacts) {
  const reasons = [];
  const s = scrub(String(text));
  const cl = clausesOf(s);
  const nums = extractNumbers(text);
  const holds = (f, x) => f.numbers.some((fn) => numberMatches(x, fn));
  const factText = (f) => `${f.label} ${f.value}`;
  cl.forEach((c, ci) => {
    const inClause = nums.filter((x) => x.clause === ci);
    const values = inClause.filter((x) => VALUE_UNITS.has(x.unit));
    /* order / superlative / constancy words must be backed by a cited fact that uses them */
    for (const [re, factRe, name] of CLAIMS) {
      if (!re.test(c.text)) continue;
      const backing = factRe ? citedFacts.filter((f) => factRe.test(factText(f))) : [];
      if (!backing.length) {
        reasons.push(`"${c.text.match(re)[0]}" (${name}) is not stated by any cited fact`);
        continue;
      }
      for (const v of values) {
        if (!backing.some((f) => holds(f, v))) {
          reasons.push(`"${v.raw}" is called ${name}, but it does not come from a cited ${name} fact`);
        }
      }
    }
    /* each value must come from a fact about the quantity named next to it */
    const hits = [];
    for (const [re, labelRe, unit, name] of QUANTITIES) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(c.text))) hits.push({ at: c.start + m.index, labelRe, unit, name });
    }
    for (const v of values) {
      const cand = hits.filter((h) => h.unit === v.unit);
      if (!cand.length) continue;
      const h = cand.reduce((a, b) => (Math.abs(b.at - v.at) < Math.abs(a.at - v.at) ? b : a));
      if (!citedFacts.some((f) => h.labelRe.test(f.label) && holds(f, v))) {
        reasons.push(`"${v.raw}" is stated as ${h.name}, but no cited ${h.name} fact gives that value`);
      }
    }
    /* "before/after time zero" with no time number must match the cited facts */
    if (!inClause.some((x) => isTime(x) && x.rel)) {
      if (BEFORE_T0_RE.test(c.text) && !citedFacts.some((f) => /before time zero/i.test(factText(f)))) {
        reasons.push('says "before time zero", but no cited fact describes a time before time zero');
      }
      if (AFTER_T0_RE.test(c.text) && !citedFacts.some((f) => /after time zero/i.test(factText(f)))) {
        reasons.push('says "after time zero", but no cited fact describes a time after time zero');
      }
    }
  });
  return reasons;
}

/** Clean model text for checking and rendering: one line, inline [Fn] markers removed. */
export function cleanText(t) {
  return String(t).replace(/\[\s*F\d+(?:\s*[,;]\s*F?\d+)*\s*\]/gi, ' ').replace(/\s+/g, ' ').replace(/\s+([.,;:])/g, '$1').trim();
}
const MD_RE = /[#|*_`<>\\~[\]{}]|^\s*[-+=>]|\bhttps?:/;

/**
 * Check one sentence {text, cites} against the fact table.
 * Returns { ok, reasons[], text, cites } with cites normalised to "F<n>" and text cleaned.
 */
export function checkSentence(sentence, facts) {
  const byId = new Map(facts.map((f) => [f.id, f]));
  const reasons = [];
  const rawText = sentence?.text;
  if (rawText !== undefined && rawText !== null && typeof rawText !== 'string') reasons.push('text is not a string');
  const text = typeof rawText === 'string' ? cleanText(rawText) : '';
  const cites = [...new Set((Array.isArray(sentence?.cites) ? sentence.cites : [])
    .map((c) => String(c).trim().replace(/^\[|\]$/g, '').toUpperCase())
    .map((c) => (/^\d+$/.test(c) ? 'F' + c : c)))];
  if (!text && !reasons.length) reasons.push('empty sentence');
  if (cites.length === 0) reasons.push('no fact cited');
  const unknown = cites.filter((c) => !byId.has(c));
  if (unknown.length) reasons.push(`cites unknown fact id(s): ${unknown.join(', ')}`);
  if (!text) return { ok: false, reasons, text, cites };
  if (MD_RE.test(text)) reasons.push('contains Markdown/HTML control characters or a link');
  if (text.length > 400) reasons.push('sentence too long');
  const cited = cites.filter((c) => byId.has(c)).map((c) => byId.get(c));
  const allowed = cited.flatMap((f) => f.numbers.map((nn) => ({ ...nn, id: f.id })));
  for (const nn of extractNumbers(text)) {
    if (nn.word) {
      reasons.push(`spelled-out number "${nn.raw}": numbers must be written in digits as in the facts`);
      continue;
    }
    if (nn.unknownUnit) {
      reasons.push(`number "${nn.raw} ${nn.unknownUnit}" uses a unit that is not in the facts`);
      continue;
    }
    if (nn.rel === 'conflict') {
      reasons.push(`number "${nn.raw}" has a minus sign but is said to be after time zero`);
      continue;
    }
    if (!allowed.some((f) => numberMatches(nn, f))) {
      const have = allowed.map((f) => `${show(f)}${f.rel ? ' ' + f.rel : ''} (${f.id})`).join(', ') || 'none';
      reasons.push(`number "${nn.raw}${nn.rel ? ' ' + nn.rel : ''}${nn.side ? ' ' + nn.side : ''}" not found in cited facts [cited numbers: ${have}]`);
    }
  }
  reasons.push(...pairingReasons(text, cited));
  reasons.push(...trendReasons(text, cited));
  reasons.push(...stateReasons(text, cited, facts));
  reasons.push(...meaningReasons(text, cited));
  const s = scrub(text);
  for (const [re, word] of BANNED) if (re.test(s)) reasons.push(`speculative / banned wording: "${word}"`);
  return { ok: reasons.length === 0, reasons: [...new Set(reasons)], text, cites };
}

/** Check a model answer; returns { accepted[], rejected[] }. Repeated sentences are rejected. */
export function checkNarrative(answer, facts) {
  const accepted = [], rejected = [];
  const list = answer && typeof answer === 'object' && Array.isArray(answer.sentences) ? answer.sentences : null;
  if (!list) return { accepted, rejected: [{ text: '(whole answer)', cites: [], reasons: ['answer is not {"sentences":[...]}'] }] };
  const seen = new Set();
  for (const sent of list) {
    const r = checkSentence(sent, facts);
    const key = r.text.toLowerCase().replace(/[^a-z0-9.%-]+/g, ' ').trim();
    if (r.ok && seen.has(key)) { r.ok = false; r.reasons.push('repeats an earlier sentence'); }
    if (r.ok) seen.add(key);
    (r.ok ? accepted : rejected).push(r);
  }
  return { accepted: accepted.slice(0, 8), rejected };
}

/* ------------------------------------------------------------------ */
/* deterministic fallback narrative (built only from facts)            */
/* ------------------------------------------------------------------ */
export function templateNarrative(facts) {
  const F = (label) => facts.find((f) => f.label.startsWith(label));
  const out = [];
  const say = (text, ...fs) => out.push({ text, cites: fs.map((f) => f.id) });
  const seq = F('Record sequence number'), integ = F('Integrity status');
  if (integ.state.integrity === 'unpinned') {
    say(`The signature of record ${seq.value} is valid only against the key embedded in the record; the signer key was not pinned.`, seq, integ);
  } else if (integ.state.othersFailed) {
    say(`Record ${seq.value} passed its own hash and signature checks.`, seq, integ);
  } else {
    say(`Record ${seq.value} passed integrity verification: its hash, signature and hash-chain link were verified.`, seq, integ);
  }
  const s5 = facts.find((f) => /^Speed (5\.0 s before|at the earliest)/.test(f.label));
  const s5off = s5.numbers.find((x) => x.unit === 's');
  say(`At ${fmt(s5off.v, s5off.dec)} s before time zero the recorded speed was ${s5.value}.`, s5);
  const stB = F('Steering input began'), st0 = F('Steering wheel angle at time zero');
  if (stB.numbers.length) {
    const at = fmt(stB.numbers[0].v, 2);
    say(stB.state?.fromBufferStart
      ? `The steering wheel was already turned at the start of the recorded data (${at} s before time zero), and the steering wheel angle was ${st0.value} at time zero.`
      : `Steering input began ${at} s before time zero and the steering wheel angle was ${st0.value} at time zero.`, stB, st0);
  }
  const brk = F('Service brake first applied'), dec = F('Braking deceleration'), abs = F('ABS activity');
  const b = brk.state.brake;
  if (b.ever) {
    const on = fmt(brk.numbers[0].v, 2);
    const first = b.fromBufferStart
      ? `The service brake was already applied at the start of the recorded data (${on} s before time zero)`
      : `The service brake was applied ${on} s before time zero`;
    say(b.released ? `${first} and was released ${fmt(brk.numbers[1].v, 2)} s before time zero.`
      : `${first} and was still applied at time zero.`, brk);
    if (dec.state?.decel) say(`The mean braking deceleration over the brake run was ${show(dec.numbers[0])}.`, dec);
    else say(`The mean longitudinal acceleration over the brake run was +${fmt(dec.numbers[0].v, 2)} g, with no net deceleration.`, dec);
  } else {
    say('No service brake application was recorded in the pre-crash data.', brk);
  }
  say(`ABS activity: ${abs.value}.`, abs);
  const v0 = F('Speed at time zero');
  say(`The vehicle speed at time zero was ${v0.value}.`, v0);
  const mx = F('Maximum longitudinal delta-V'), mxt = F('Time of maximum delta-V');
  if (mx.numbers.length) {
    say(`The maximum longitudinal delta-V was ${show(mx.numbers[0])}, reached ${show(mxt.numbers[0])} after time zero.`, mx, mxt);
  } else {
    say('The record contains no delta-V points.', F('Delta-V data recorded'));
  }
  const belt = F('Driver safety belt'), lock = F('Record locked');
  say(`The driver safety belt was recorded as ${belt.value} at time zero.`, belt);
  say(`The record is ${lock.state.locked ? 'locked' : 'not locked'} and the airbag deployment flag is ` +
      `${lock.state.airbag ? 'set' : 'not set'}.`, lock);
  const ph = F('Commit phase');
  if (ph) {
    if (ph.numbers.length) say(`This reconstruction is taken from the phase ${ph.numbers[0].v} record.`, ph);
    else say('The commit phase is not recorded in this file.', ph);
  }
  const win = F('10 Hz pre-crash window');
  if (win) {
    if (win.value.startsWith('none')) say('The record contains no 10 Hz samples.', win);
    else say(`The 10 Hz pre-crash window is ${win.value}.`, win);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* 3. model                                                            */
/* ------------------------------------------------------------------ */
export function factTableText(facts) {
  return facts.map((f) => `${f.id} | ${f.label} | ${f.value}`).join('\n');
}

const SYSTEM_PROMPT = `You are a neutral crash-data analyst writing for an accident investigator.
Context: the data come from an event data recorder (EDR) record as described by US 49 CFR Part 563.
Time zero is the start of the event (when the longitudinal delta-V trigger window began).
Pre-crash data are vehicle speed, brake, throttle, steering, ABS and belt status before time zero.
Delta-V is the cumulative change of longitudinal velocity after time zero; negative means slowing.

Write a factual reconstruction of 4 to 8 sentences, in time order, using ONLY the numbered facts given.
STRICT RULES:
1. Every sentence must list in "cites" the id of EVERY fact it takes a number or statement from (e.g. ["F11","F12"]).
2. Copy every number exactly as it is written in a cited fact (label or value), with its unit. Never compute new numbers: no differences, sums, averages, rates or conversions.
3. Do not mention fact ids or the regulation in the text.
4. No speculation: do not discuss fault, blame, causes, intent, driver state (alcohol, distraction, fatigue), injuries, weather, road conditions, other vehicles or people, or what anyone should have done. No hedging words (likely, probably, possibly, suggests, seems, indicates).
   No interpretation or value judgements: never add clauses like "indicating ...", "providing ...", "significant", "severe", "critical", "sudden". State the recorded values and stop.
5. Neutral investigator tone, past tense, one or two facts per sentence.
6. Write every number in digits (never "ninety" or "one second"). Keep "before time zero" / "after time zero" and "left" / "right" exactly as in the fact.
7. Words such as peak, maximum, mean, first, latest, last, still, continuously may only be used when the cited fact uses the same word. Never say "range", "constant" or "remained".
8. State the belt, airbag deployment flag, lock, ABS, brake and integrity facts exactly as written (for example "the airbag deployment flag was set"). Never say the airbag deployed.
9. Never mention impacts, collisions, objects, other vehicles, passengers or occupant movement: the record contains none of these.

Example with made-up facts (NOT the real record):
  F6 | Speed at time zero | 41.2 km/h
  F11 | Maximum longitudinal delta-V (negative = slowing) | -18.3 km/h
  F12 | Time of maximum delta-V | 230 ms after time zero
Good sentence: {"text":"The vehicle speed at time zero was 41.2 km/h.","cites":["F6"]}
Good sentence: {"text":"The maximum longitudinal delta-V was -18.3 km/h, reached 230 ms after time zero.","cites":["F11","F12"]}
Bad (number 230 ms not in a cited fact): {"text":"Delta-V peaked at -18.3 km/h 230 ms after time zero.","cites":["F11"]}
Bad (computed number): {"text":"Speed fell by 20 km/h.","cites":["F6"]}

Answer with JSON only: {"sentences":[{"text":"...","cites":["F6"]}, ...]}`;

const SCHEMA = {
  type: 'object',
  properties: {
    sentences: {
      type: 'array',
      minItems: 4,
      maxItems: 8,
      items: {
        type: 'object',
        properties: { text: { type: 'string' }, cites: { type: 'array', minItems: 1, items: { type: 'string' } } },
        required: ['text', 'cites'],
      },
    },
  },
  required: ['sentences'],
};

/** Topic outline (fact ids grouped by subject) so a small model covers the record in order. */
function outline(facts) {
  const ids = (re) => facts.filter((f) => re.test(f.label)).map((f) => f.id).join(', ');
  return [
    `1. integrity of the record: ${ids(/^(Record sequence|Integrity)/)}`,
    `2. speed before the event: ${ids(/^Speed (?!at time zero)/)}`,
    `3. steering and throttle: ${ids(/^(Steering|Throttle)/)}`,
    `4. braking and ABS: ${ids(/^(Service brake|Braking|Peak longitudinal|ABS)/)}`,
    `5. at time zero: ${ids(/^(Speed at time zero|Lateral acceleration)/)}`,
    `6. delta-V after time zero: ${ids(/delta-V/i)}`,
    `7. belt and record flags: ${ids(/^(Driver safety belt|Record locked)/)}`,
  ].join('\n');
}

export class ModelUnavailable extends Error {}

/** Ask the model; any transport, HTTP or decoding problem becomes ModelUnavailable (template fallback). */
async function askModel(args) {
  try {
    return await askModelOnce(args);
  } catch (e) {
    if (e instanceof ModelUnavailable) throw e;
    throw new ModelUnavailable(`model call failed: ${String(e?.message || e).slice(0, 200)}`);
  }
}

async function askModelOnce({ url, model, facts, feedback }) {
  let user = `FACTS (id | fact | value):\n${factTableText(facts)}\n\n` +
    `Suggested order of topics (fact ids):\n${outline(facts)}\n\n` +
    'Write the reconstruction now as JSON, 4 to 8 sentences, one topic per sentence.';
  if (feedback) {
    user += `\n\nYour previous answer had sentences rejected by the citation checker:\n${feedback}\n` +
      'Write a new answer. Copy numbers exactly as they appear in the facts you cite, and cite every fact whose numbers you use.';
  }
  let res;
  try {
    res = await fetch(`${url.replace(/\/$/, '')}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model, stream: false, format: SCHEMA,
        options: { temperature: 0.1, seed: 563 },
        messages: [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: user }],
      }),
      signal: AbortSignal.timeout(180000),
    });
  } catch (e) {
    const why = e.cause?.code || e.cause?.errors?.[0]?.code || (e.name === 'TimeoutError' ? 'timed out' : e.cause?.message || e.message);
    throw new ModelUnavailable(`cannot reach ${url}: ${why}`);
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new ModelUnavailable(`model ${model} at ${url} returned HTTP ${res.status} ${body.slice(0, 200)}`);
  }
  const body = await res.text();
  let j;
  try {
    j = JSON.parse(body);
  } catch {
    throw new ModelUnavailable(`model endpoint ${url} returned non-JSON: ${body.replace(/\s+/g, ' ').slice(0, 120)}`);
  }
  const content = j?.message?.content;
  if (typeof content !== 'string') return { _invalid: JSON.stringify(content ?? null).slice(0, 300) };
  let ans;
  try {
    ans = JSON.parse(content);
  } catch {
    return { _invalid: content.slice(0, 300) };
  }
  /* null, arrays, numbers ...: not an answer object */
  if (ans === null || typeof ans !== 'object' || Array.isArray(ans)) return { _invalid: content.slice(0, 300) };
  return ans;
}

/* ------------------------------------------------------------------ */
/* verify + reconstruct                                                */
/* ------------------------------------------------------------------ */
export function runVerify(cmd, cwd) {
  const r = spawnSync(cmd, { shell: true, cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (r.error) throw new Error(`verify command failed to start: ${r.error.message}`);
  const out = (r.stdout || '').trim();
  // edr-verify exits 1 when any record fails; its JSON is still what we want
  if (!out.startsWith('{')) {
    throw new Error(`verify command produced no JSON (exit ${r.status}): ${(r.stderr || out).trim().slice(0, 300)}`);
  }
  try {
    return JSON.parse(out);
  } catch (e) {
    throw new Error(`verify command output is not valid JSON: ${e.message}`);
  }
}

/**
 * Fields of one edr-verify record that the fact table reads and that are not
 * finite numbers. edr-verify prints a NaN or infinite float as null; a
 * reconstruction must never turn that into 0. Returns field names such as
 * 'max_dv_kmh' or 'pre.speed_kmh[12]'.
 */
export function nonFiniteFields(rec) {
  const bad = [];
  const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
  for (const k of ['seq', 'event_type', 'ignition_cycle', 'time_zero_ms', 'max_dv_kmh', 'max_dv_time_ms']) {
    if (rec[k] !== undefined && !isNum(rec[k])) bad.push(k);
  }
  if (Array.isArray(rec.dv_kmh)) rec.dv_kmh.forEach((v, i) => { if (!isNum(v)) bad.push(`dv_kmh[${i}]`); });
  for (const w of ['pre', 'pre10']) {
    const s = rec[w];
    if (!s || typeof s !== 'object') continue;
    for (const [k, arr] of Object.entries(s)) {
      if (k === 'n') { if (!isNum(arr)) bad.push(`${w}.n`); continue; }
      if (!Array.isArray(arr)) continue;
      arr.forEach((v, i) => { if (!isNum(v)) bad.push(`${w}.${k}[${i}]`); });
    }
  }
  return bad;
}

export async function reconstruct(verify, { seq, model = DEFAULT_MODEL, url = DEFAULT_OLLAMA, allowUnpinned = false } = {}) {
  const recs = Array.isArray(verify.records) ? verify.records : [];
  if (!recs.length) throw new Error(`no records in ${verify.dir ?? 'verify output'}`);
  // Two-phase commit: one event may have a phase-1 'pre' file and a phase-2
  // 'full' file. Prefer the full file when it still holds vehicle data. An
  // erase tombstone (erased: true, ok: true) has no samples; skip it when the
  // other phase file is still a record, and refuse when every file is a tombstone.
  const want = seq !== undefined ? seq : Math.max(...recs.map((r) => r.seq));
  const same = recs.filter((r) => r.seq === want);
  const holdsData = (r) => r.erased !== true;
  const rec = same.find((r) => r.phase === 'full' && holdsData(r))
    || same.find(holdsData)
    || same.find((r) => r.phase === 'full')
    || same[0];
  if (!rec) throw new Error(`record seq ${seq} not found (have ${[...new Set(recs.map((r) => r.seq))].join(', ')})`);
  const base = { seq: rec.seq, phase: rec.phase || 'full', file: rec.file, status: rec.status, ok: rec.ok === true, erased: rec.erased === true, dir: verify.dir };
  if (rec.ok !== true) {
    return { refused: true, record: base,
      message: `Record ${rec.seq} (${rec.file}) FAILED integrity verification: ${rec.status}. ` +
        'Its contents cannot be trusted, so no reconstruction is produced.' };
  }
  if (rec.erased === true) {
    return { refused: true, record: base,
      message: `Record ${rec.seq} (${rec.file}) is an erase tombstone. The vehicle data was removed and the hash chain was kept, so no reconstruction is produced.` };
  }
  const pinned = verify.key_pinned === true;
  if (!pinned && !allowUnpinned) {
    return { refused: true, record: { ...base, status: 'signer key not pinned' },
      message: `Record ${rec.seq} (${rec.file}): signer key not pinned, so authenticity cannot be established. ` +
        'edr-verify had no recorder public key (no pubkey file in the record directory and no -k option), so the signature was checked only against ' +
        'the key embedded in the record, and a record signed with any key passes that check. No reconstruction is produced. ' +
        'Pin the recorder key (edr-verify -k PUBKEY_FILE) or pass --allow-unpinned.' };
  }
  if (!rec.pre || !Array.isArray(rec.pre.t_ms)) throw new Error(`record ${rec.seq} has no pre-crash data in the verify output`);
  const notNumbers = nonFiniteFields(rec);
  if (notNumbers.length) {
    return { refused: true, record: { ...base, status: 'values that are not numbers' },
      message: `Record ${rec.seq} (${rec.file}) verified, but it holds values that are not finite numbers ` +
        `(edr-verify printed them as null): ${notNumbers.slice(0, 5).join(', ')}` +
        `${notNumbers.length > 5 ? ` and ${notNumbers.length - 5} more` : ''}. ` +
        'A reconstruction would have to guess them, so none is produced.' };
  }

  const othersFailed = recs.filter((r) => r !== rec && r.ok !== true).map((r) => ({ seq: r.seq, status: r.status }));
  const facts = computeFacts(rec, { key_pinned: pinned, others_failed: othersFailed });
  const rejected = [];
  const notes = [];
  if (!pinned) {
    notes.push('Signer key NOT pinned (--allow-unpinned): the signature is valid only against the key embedded in the record. ' +
      'Authenticity is NOT established; a record signed with any key would pass.');
  }
  const tombs = same.filter((r) => r !== rec && r.erased === true);
  if (tombs.length) {
    notes.push(`File ${tombs.map((r) => r.file).join(', ')} is an erase tombstone: its vehicle data was removed. This reconstruction uses ${rec.file}.`);
  }
  if (othersFailed.length || verify.failures > 0) {
    notes.push(`edr-verify reported ${Math.max(verify.failures || 0, othersFailed.length)} failed record(s) in this store: ` +
      `${othersFailed.map((o) => `record ${o.seq} (${o.status})`).join(', ') || 'see edr-verify output'}. ` +
      'This record passed its own checks, but its hash chain is only checked against stored hashes, including those of failed records.');
  }
  let narrative = null, source = 'template', modelAvailable = true;

  try {
    let feedback = null;
    for (let attempt = 1; attempt <= 2 && !narrative; attempt++) {
      const ans = await askModel({ url, model, facts, feedback });
      const { accepted, rejected: rej } = ans._invalid !== undefined
        ? { accepted: [], rejected: [{ text: ans._invalid, cites: [], reasons: ['model output is not valid JSON'] }] }
        : checkNarrative(ans, facts);
      for (const r of rej) rejected.push({ attempt, ...r });
      if (accepted.length >= 2) {
        narrative = accepted;
        source = attempt === 1 ? 'first attempt' : 'after one retry';
      } else {
        feedback = rej.map((r) => `- "${r.text}" cites [${r.cites.join(', ')}]: ${r.reasons.join('; ')}`).join('\n') ||
          '- fewer than 2 sentences were returned';
      }
    }
    if (!narrative) notes.push('Fewer than 2 model sentences passed the citation checker after one retry; deterministic template narrative used.');
  } catch (e) {
    if (!(e instanceof ModelUnavailable)) throw e;
    modelAvailable = false;
    notes.push(`Model unavailable (${e.message}); deterministic template narrative used.`);
  }
  if (!narrative) {
    narrative = templateNarrative(facts).map((s) => checkSentence(s, facts));
    const bad = narrative.filter((s) => !s.ok);
    if (bad.length) throw new Error(`internal: template sentence failed the checker: ${bad[0].text} (${bad[0].reasons})`);
    source = 'template';
  }
  return {
    refused: false,
    record: { ...base, key_pinned: pinned, signer: rec.signer, hash: rec.hash, prev_hash: rec.prev_hash,
      store_failures: othersFailed },
    model: { name: model, url, available: modelAvailable },
    narrative: { source, sentences: narrative.map(({ text, cites }) => ({ text, cites })) },
    facts: facts.map(({ id, label, value, source: s }) => ({ id, label, value, source: s })),
    rejected,
    notes,
  };
}

/* ------------------------------------------------------------------ */
/* 5. output                                                           */
/* ------------------------------------------------------------------ */
const mdCell = (s) => String(s).replace(/\|/g, '\\|').replace(/\s+/g, ' ');
/** Model text shown in the report: one line, Markdown/HTML control characters escaped. */
const mdText = (s) => String(s).replace(/\s+/g, ' ').replace(/[\\`*_{}[\]<>#|~]/g, (c) => `\\${c}`);

export function renderMarkdown(rep) {
  const L = [];
  if (rep.refused) {
    L.push(`# Amber EDR record ${rep.record.seq}: reconstruction refused`, '');
    const kind = rep.record.status === 'signer key not pinned' ? 'NOT ESTABLISHED' : rep.record.erased ? 'ERASED' : 'FAILED';
    L.push(`**Integrity: ${kind} (${rep.record.status})**`, '');
    L.push(mdText(rep.message), '');
    return L.join('\n');
  }
  const r = rep.record;
  L.push(`# Amber EDR reconstruction: record ${r.seq}`, '');
  const ids = `signer ${String(r.signer).slice(0, 16)}..., hash ${String(r.hash).slice(0, 16)}...`;
  const sf = r.store_failures || [];
  if (!r.key_pinned) {
    L.push(`**Integrity: signature valid against the key embedded in the record only; authenticity NOT established** ` +
      `(signer key not pinned; ${ids})`, '');
  } else if (sf.length) {
    L.push(`**Integrity: ${r.status} for this record; WARNING: ${sf.length} other record(s) in the store FAILED** ` +
      `(BLAKE2b hash and EdDSA signature verified, signer key pinned; hash chain checked against a store with failed records: ` +
      `${sf.map((o) => `record ${o.seq}: ${mdText(o.status)}`).join('; ')}; ${ids})`, '');
  } else {
    L.push(`**Integrity: ${r.status}** (BLAKE2b hash, EdDSA signature and hash chain verified by edr-verify; signer key pinned; ${ids})`, '');
  }
  L.push(`File: \`${r.file}\`  `);
  L.push(`Narrative: ${rep.narrative.source === 'template' ? 'deterministic template (built only from the fact table)'
    : `${rep.model.name} via Ollama, ${rep.narrative.source}`}; every sentence passed the citation checker.`, '');
  for (const n of rep.notes) L.push(`> Note: ${mdText(n)}`, '');
  L.push('## Reconstruction', '');
  L.push(rep.narrative.sentences.map((s) => `${mdText(s.text).replace(/\s*$/, '')} ${s.cites.map((c) => `[${mdText(c)}]`).join('')}`).join(' '), '');
  L.push('*Describes only the vehicle data in this record. It is not a determination of cause or fault.*', '');
  L.push('## Fact table', '');
  L.push('| ID | Fact | Value | Source |', '|---|---|---|---|');
  for (const f of rep.facts) L.push(`| ${f.id} | ${mdCell(f.label)} | ${mdCell(f.value)} | \`${mdCell(f.source)}\` |`);
  L.push('', '## Rejected sentences', '');
  if (!rep.rejected.length) L.push('None.');
  for (const x of rep.rejected) {
    L.push(`- (attempt ${x.attempt}) "${mdText(x.text)}" cites [${mdText(x.cites.join(', ')) || 'none'}]: ${mdText(x.reasons.join('; '))}`);
  }
  L.push('');
  return L.join('\n');
}

/* ------------------------------------------------------------------ */
/* CLI                                                                 */
/* ------------------------------------------------------------------ */
function parseArgs(argv) {
  const o = { verifyCmd: DEFAULT_VERIFY_CMD, model: DEFAULT_MODEL, url: DEFAULT_OLLAMA, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    if (a === '--verify-cmd') o.verifyCmd = val();
    else if (a === '--seq') { o.seq = Number(val()); if (!Number.isInteger(o.seq) || o.seq < 1) throw new Error('--seq must be a positive integer'); }
    else if (a === '--model') o.model = val();
    else if (a === '--ollama') o.url = val();
    else if (a === '--out') o.out = val();
    else if (a === '--json') o.json = true;
    else if (a === '--allow-unpinned') o.allowUnpinned = true;
    else if (a === '-h' || a === '--help') o.help = true;
    else throw new Error(`unknown argument ${a}`);
  }
  return o;
}

async function main() {
  let o;
  try {
    o = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`edr-reader: ${e.message}`);
    return 1;
  }
  if (o.help) {
    console.log('usage: node host/edr-reader/reader.mjs [--verify-cmd "<cmd>"] [--seq N] [--model qwen2.5:3b] [--ollama URL] [--out report.md] [--json] [--allow-unpinned]');
    return 0;
  }
  let rep;
  try {
    const verify = runVerify(o.verifyCmd, process.cwd());
    rep = await reconstruct(verify, { seq: o.seq, model: o.model, url: o.url, allowUnpinned: !!o.allowUnpinned });
  } catch (e) {
    console.error(`edr-reader: ${e.message}`);
    return 1;
  }
  const text = o.json ? JSON.stringify(rep, null, 2) + '\n' : renderMarkdown(rep);
  if (o.out) {
    fs.writeFileSync(o.out, text);
    console.error(`edr-reader: wrote ${o.out}`);
  }
  if (!o.out || rep.refused) process.stdout.write(text);
  return rep.refused ? 2 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => { process.exitCode = code; });
}
