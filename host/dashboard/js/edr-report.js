/* The printable EDR report for one record (report.html): what an investigator
 * downloading a Part 563 recorder expects, built from edr-verify -j output.
 * Pure (no DOM): renderReport() returns HTML, every value escaped, so
 * test-report.mjs renders it in node from real mkrecords output.
 *
 * Counts, verdicts and vehicle physics only. Nothing here reads or shows a
 * commit time or any other measured timing (licence 4.6(i)).
 * SPDX-License-Identifier: Apache-2.0 */
import { isNum, isErased, phaseLabel, completeFile, eventFiles, incompleteEvent, atMinusOne } from './records.js';

export const MAPPING_URL = 'https://github.com/luvudeshi/amber-qnx/blob/main/docs/part563-mapping.md';

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
const minus = (s) => String(s).replace(/^-/, '−');
/** Round for display; null stays a dash. The record keeps the full value. */
export const fmt = (v, d = 0) => (isNum(v) ? minus((Math.abs(v) < 0.5 * 10 ** -d ? 0 : v).toFixed(d)) : '–');
const onOff = (v) => (v == null ? '–' : v ? 'On' : 'Off');
const yesNo = (v) => (v ? 'Yes' : 'No');
export const groupHex = (h) => String(h || '').replace(/(.{4})(?=.)/g, '$1 ');
const ZERO = '0'.repeat(64);

/** Fingerprint check for the cover: compares what the examiner typed with the signing key. */
export function fingerprintMatch(expected, signer) {
  const e = String(expected || '').toLowerCase().replace(/[^0-9a-f]/g, '');
  if (!e) return 'empty';
  if (e.length !== 64) return 'invalid';
  return e === String(signer || '').toLowerCase() ? 'match' : 'mismatch';
}

/** Part 563 element names for the 10 Hz pre-crash table, with display rounding. */
const PRE_COLUMNS = [
  { key: 'speed_kmh', name: 'Speed, vehicle indicated', unit: 'km/h', f: (v) => fmt(v, 0) },
  { key: 'throttle_pct', name: 'Accelerator pedal, % full', unit: '%', f: (v) => fmt(v, 0) },
  { key: 'brake_on', name: 'Service brake, on/off', f: onOff },
  { key: 'abs_active', name: 'ABS activity', f: onOff },
  { key: 'steering_deg', name: 'Steering input', unit: 'degrees, + is left', f: (v) => fmt(v, 0) },
  { key: 'accel_long_g', name: 'Longitudinal acceleration', unit: 'g', f: (v) => fmt(v, 2) },
  { key: 'accel_lat_g', name: 'Lateral acceleration', unit: 'g', f: (v) => fmt(v, 2) },
];

/** Rows of the -20 s to 0 s table: { t, cells[] }, oldest first. */
export function preCrashRows(r) {
  const s = r && r.pre10;
  if (!s || !Array.isArray(s.t_ms) || isErased(r)) return { columns: [], rows: [] };
  const columns = PRE_COLUMNS.filter((c) => Array.isArray(s[c.key]));
  const n = Math.min(s.n ?? s.t_ms.length, s.t_ms.length);
  const rows = [];
  for (let i = 0; i < n; i++) {
    const t = isNum(s.t_ms[i]) ? (s.t_ms[i] - r.time_zero_ms) / 1000 : null;
    rows.push({ t, cells: columns.map((c) => c.f(s[c.key][i])) });
  }
  return { columns, rows };
}

/** Delta-V rows 0..250 ms every 10 ms, as stored (n_dv points). */
export function deltaVRows(r) {
  if (!r || !Array.isArray(r.dv_kmh) || isErased(r)) return [];
  return r.dv_kmh.map((v, i) => ({ ms: i * 10, v }));
}

function dvSvg(rows, r) {
  const W = 640, H = 250, L = 48, R = 26, T = 14, B = 34;
  const pts = rows.filter((p) => isNum(p.v));
  const lo = Math.min(-30, ...pts.map((p) => Math.floor((p.v - 4) / 10) * 10));
  const hi = Math.max(5, ...pts.map((p) => Math.ceil((p.v + 2) / 5) * 5));
  const X = (ms) => L + (ms / 250) * (W - L - R);
  const Y = (v) => T + ((hi - v) / (hi - lo)) * (H - T - B);
  const g = [];
  for (let v = Math.ceil(lo / 10) * 10; v <= hi; v += 10) {
    g.push(`<line x1="${L}" x2="${W - R}" y1="${Y(v).toFixed(1)}" y2="${Y(v).toFixed(1)}" class="${v === 0 ? 'axis' : 'grid'}"/>`,
      `<text x="${L - 6}" y="${(Y(v) + 4).toFixed(1)}" text-anchor="end">${esc(minus(String(v)))}</text>`);
  }
  for (let ms = 0; ms <= 250; ms += 50) {
    g.push(`<line x1="${X(ms).toFixed(1)}" x2="${X(ms).toFixed(1)}" y1="${T}" y2="${H - B}" class="grid"/>`,
      `<text x="${X(ms).toFixed(1)}" y="${H - B + 16}" text-anchor="middle">${ms}${ms === 250 ? ' ms' : ''}</text>`);
  }
  for (const [v, label] of [[-8, 'Trigger, 8 km/h'], [-25, 'Lock, 25 km/h']]) {
    if (v < lo) continue;
    g.push(`<line x1="${L}" x2="${W - R}" y1="${Y(v).toFixed(1)}" y2="${Y(v).toFixed(1)}" class="ref"/>`,
      `<text x="${W - R - 4}" y="${(Y(v) - 4).toFixed(1)}" text-anchor="end" class="ref-label">${esc(label)}</text>`);
  }
  const line = pts.map((p) => `${X(p.ms).toFixed(1)},${Y(p.v).toFixed(1)}`).join(' ');
  const dots = pts.map((p) => `<circle cx="${X(p.ms).toFixed(1)}" cy="${Y(p.v).toFixed(1)}" r="2.6"/>`).join('');
  const max = isNum(r.max_dv_kmh) && r.max_dv_time_ms <= 250
    ? `<circle cx="${X(r.max_dv_time_ms).toFixed(1)}" cy="${Y(r.max_dv_kmh).toFixed(1)}" r="5" class="max"/>` : '';
  return `<svg class="dv-graph" viewBox="0 0 ${W} ${H}" role="img" aria-label="Delta-V from 0 to 250 ms after time zero, ${pts.length} stored points">`
    + `${g.join('')}<polyline points="${line}" class="dv-line"/>${dots}${max}`
    + `<text x="12" y="${T + (H - T - B) / 2}" transform="rotate(-90 12 ${T + (H - T - B) / 2})" text-anchor="middle">km/h</text></svg>`;
}

const OUTCOME = {
  full: 'Full intact: every event has its full record',
  'pre-only': 'Phase-1 intact: the newest event has only its phase 1 file',
  absent: 'Cleanly absent: no records',
  corrupt: 'Corrupt: at least one file failed verification',
};

const row = (k, v, cls = '') => `<tr><th scope="row">${esc(k)}</th><td${cls ? ` class="${cls}"` : ''}>${v}</td></tr>`;

/**
 * verify: the /api/records answer (edr-verify -j); record: the file to report on;
 * info: /api/edr-info ({ tool, ignition: { available, value, error }, retrieved }).
 */
export function renderReport({ verify, record: r, info = {} }) {
  const records = (verify && verify.records) || [];
  const erased = isErased(r);
  const phase = phaseLabel(r);
  const files = eventFiles(records, r.seq);
  const incomplete = incompleteEvent(r, records);
  const ign = info.ignition || {};
  const ignDownload = ign.available ? esc(ign.value) : `Not available${ign.error ? ` (${esc(ign.error)})` : ''}`;
  const retrieved = info.retrieved ? new Date(info.retrieved) : null;
  const when = retrieved && !Number.isNaN(retrieved.getTime())
    ? `${retrieved.toISOString().slice(0, 10)} ${retrieved.toISOString().slice(11, 16)} UTC` : '–';
  const out = [];

  /* ---- (a) cover ---- */
  out.push(`<header class="cover">
<p class="kicker">Event data recorder report, US 49 CFR Part 563</p>
<h1>Record ${esc(r.seq)}${phase ? `, ${esc(phase)}` : ''}</h1>
<p class="file">File ${esc(r.file || '–')}</p>
<table class="kv cover-table"><tbody>
${row('Case number', '<input id="case-no" class="field" type="text" autocomplete="off" aria-label="Case number">')}
${row('Examiner', '<input id="examiner" class="field" type="text" autocomplete="off" aria-label="Examiner">')}
${row('Retrieved', esc(when))}
${row('Retrieved with', `${esc(info.tool || 'Amber dashboard')}, edr-verify -j, record format version ${esc(r.version ?? '–')}`)}
${row('Ignition cycle at download', ignDownload)}
${row('Signing key fingerprint', `<code>${esc(groupHex(r.signer) || '–')}</code>`, 'mono')}
${row('Key pinned for this check', verify && verify.key_pinned ? 'Yes, the store’s pinned public key' : 'No: checked only against the key inside the record')}
${row('Expected fingerprint', `<input id="expected-key" class="field mono" type="text" autocomplete="off" spellcheck="false" aria-label="Expected signing key fingerprint" aria-describedby="key-match" data-signer="${esc(r.signer || '')}"><span id="key-match" class="key-match" role="status"></span>`)}
</tbody></table>
</header>`);

  /* ---- (b) system status at the event ---- */
  const belt = atMinusOne(r, 'belt_driver');
  const lamp = atMinusOne(r, 'airbag_lamp');
  const cf = completeFile(r);
  const status = [];
  if (erased) status.push(row('Record', 'Erased: the vehicle data was removed and the hash chain kept', 'warn'));
  else if (incomplete) status.push(row('Event', 'Incomplete event: kept as evidence. Power or the recorder stopped before the 250 ms delta-V window was recorded and sealed, so only phase 1 exists, and Amber refuses to erase it.', 'warn'));
  else if (r.phase === 'pre') status.push(row('Event', `Phase 1 file of an event whose full record is also stored (${esc(files.find((x) => x.phase === 'full')?.file || '')})`));
  else if (r.phase === 'full') status.push(row('Event', 'Complete: sealed at the trigger (phase 1) and once the 250 ms delta-V window was recorded (phase 2)'));
  status.push(row('Ignition cycle, crash', esc(r.ignition_cycle ?? '–')));
  status.push(row('Ignition cycle, download', ignDownload));
  if (!erased) {
    status.push(row(`Safety belt status, driver${belt && belt.at !== 'record' ? ` (at ${minus(belt.at)})` : ''}`, belt ? (belt.value ? 'Buckled' : 'Unbuckled') : 'Not in this readout'));
    status.push(row(`Frontal air bag warning lamp${lamp && lamp.at !== 'record' ? ` (at ${minus(lamp.at)})` : ''}`, lamp ? onOff(lamp.value) : 'Not in this readout'));
  }
  status.push(row('Complete file recorded', cf ? `${yesNo(cf.value)}${cf.from === 'phase' ? ' (from the file’s phase)' : ''}` : '–'));
  status.push(row('Locked against erase', r.locked ? 'Yes' : incomplete ? 'No flag, but an incomplete event can’t be erased' : 'No'));
  status.push(row('Air bag threshold reached (simulated)', yesNo(r.airbag)));
  if (!erased) {
    status.push(row('Maximum delta-V, longitudinal', isNum(r.max_dv_kmh) ? `${fmt(r.max_dv_kmh, 0)} km/h` : '–'));
    status.push(row('Time, maximum delta-V', isNum(r.max_dv_time_ms) ? `${esc(r.max_dv_time_ms)} ms after time zero` : '–'));
    if ('time_to_deploy_ms' in r) {
      status.push(row('Frontal air bag deployment, time to deploy (simulated)',
        isNum(r.time_to_deploy_ms) ? `${esc(r.time_to_deploy_ms)} ms after time zero, where delta-V first reached the 25 km/h threshold` : 'Threshold not reached in the stored points'));
    }
  }
  out.push(`<section><h2>System status at the event</h2><table class="kv"><tbody>${status.join('\n')}</tbody></table></section>`);

  /* ---- (c) pre-crash data ---- */
  const pre = preCrashRows(r);
  if (pre.rows.length) {
    const first = pre.rows.find((x) => x.t != null);
    out.push(`<section class="pre"><h2>Pre-crash data, −20 s to 0 s at 10 Hz</h2>
<p class="note">${pre.rows.length} samples${first ? `, from ${esc(fmt(first.t, 1))} s` : ''} to time zero. Part 563 asks for −20.0 s to 0 s; Amber keeps −19.9 s to 0 s. Rounded for display: speed to 1 km/h, accelerator to 1%, steering to 1 degree, acceleration to 0.01 g. The record keeps the full values (edr-verify -j prints them).</p>
<table class="grid-table"><thead><tr><th scope="col">Time from time zero, s</th>${pre.columns.map((c) => `<th scope="col">${esc(c.name)}${c.unit ? `<span class="unit">${esc(c.unit)}</span>` : ''}</th>`).join('')}</tr></thead>
<tbody>${pre.rows.map((x) => `<tr${x.t === 0 ? ' class="zero"' : ''}><th scope="row">${esc(x.t == null ? '–' : fmt(x.t, 1))}</th>${x.cells.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('\n')}</tbody></table>
${pre.columns.length < PRE_COLUMNS.length ? `<p class="note">This readout has only ${esc(pre.columns.map((c) => c.name.toLowerCase()).join(', '))} for the 10 Hz window. The other elements are in the binary record.</p>` : ''}
</section>`);
  } else if (!erased) {
    out.push('<section class="pre"><h2>Pre-crash data, −20 s to 0 s at 10 Hz</h2><p class="note">This record has no 10 Hz window.</p></section>');
  }

  /* ---- (d) delta-V ---- */
  const dv = deltaVRows(r);
  if (dv.length) {
    const partial = dv.length < 26;
    out.push(`<section class="dv"><h2>Delta-V, longitudinal, 0 to 250 ms</h2>
<p class="note">Cumulative change in speed after time zero, every 10 ms, rounded to 1 km/h; negative means slowing.${partial ? ` This phase 1 file holds the ${dv.length} points from time zero to the trigger; the rest of the 250 ms window is only in a phase 2 file.` : ''}</p>
<figure class="dv-fig">${dvSvg(dv, r)}<figcaption>Delta-V, km/h. Dots are the stored points; the ring is the maximum delta-V.</figcaption></figure>
<div class="dv-tables">${[dv.slice(0, 13), dv.slice(13)].filter((part) => part.length).map((part) => `<table class="grid-table narrow"><thead><tr><th scope="col">ms after time zero</th><th scope="col">Delta-V<span class="unit">km/h</span></th></tr></thead>
<tbody>${part.map((p) => `<tr><th scope="row">${p.ms}</th><td>${esc(fmt(p.v, 0))}</td></tr>`).join('')}</tbody></table>`).join('')}</div>
</section>`);
  }

  /* ---- (e) data limitations ---- */
  out.push(`<section class="limits"><h2>Data limitations</h2><ul>
<li>Simulated vehicle. Every value comes from Amber’s vehicle simulator, not a real car. What Amber does for real is record, seal and protect the signals.</li>
<li>Partial elements: complete file recorded is the record’s phase 2 flag; lateral and longitudinal acceleration are kept before the crash only; the time of maximum delta-V can fall after the last stored point.</li>
<li>Time to deploy is where the stored delta-V first reaches the simulated 25 km/h threshold. There is no airbag.</li>
<li>Not recorded: multi-event number, time from event 1 to 2, the passenger belt and the other elements the simulated car doesn’t have.</li>
<li>Element by element: <a href="${esc(MAPPING_URL)}">docs/part563-mapping.md</a>.</li>
<li>Amber is a hackathon prototype, not a certified recorder.</li>
</ul></section>`);

  /* ---- (f) verification ---- */
  const verdict = erased ? 'Erased tombstone verified: its header, hash chain link and signature hold'
    : r.ok ? 'Verified: the hashes, the hash chain and the signature hold' : `Failed verification: ${r.status}`;
  out.push(`<section class="verify"><h2>Verification</h2>
<p class="verdict ${r.ok || erased ? 'ok' : 'bad'}">${esc(verdict)}</p>
<table class="kv"><tbody>
${row('This file', esc(r.status || '–'))}
${row('Whole store', esc(OUTCOME[verify && verify.outcome] || (verify && verify.outcome) || '–'))}
${row('Files failing', esc(verify ? verify.failures ?? '–' : '–'))}
${row('Pinned key required (-K)', verify && 'key_required' in verify ? yesNo(verify.key_required) : 'Not asked')}
</tbody></table>
<h3>Hashes of this event’s files (BLAKE2b-256)</h3>
<p class="note">The data hash covers all the vehicle data in the file. The record hash covers the header, which holds the data hash, the flags, the sequence number and the previous file’s hash; the signature is over the record hash.</p>
<table class="grid-table hashes"><thead><tr><th scope="col">File</th><th scope="col">Status</th><th scope="col">Data hash</th><th scope="col">Record hash</th><th scope="col">Previous hash</th></tr></thead><tbody>
${(files.length ? files : [r]).map((f) => `<tr${f === r ? ' class="this"' : ''}><th scope="row">${esc(f.file || f.seq)}</th><td>${esc(f.status || '–')}</td><td><code>${esc(groupHex(f.data_hash) || '–')}</code></td><td><code>${esc(groupHex(f.hash) || '–')}</code></td><td><code>${esc(!f.prev_hash || f.prev_hash === ZERO ? 'start of chain' : groupHex(f.prev_hash))}</code></td></tr>`).join('\n')}
</tbody></table>
<h3>Check it yourself, offline</h3>
<ol class="steps">
<li>Copy the record files (<code>event_*.edr</code>) from the recorder’s store, <code>/data/edr</code>, into an empty folder, for example <code>evidence/</code>.</li>
<li>Get the recorder’s public key (32 bytes) from a source you trust, not from the same store, and save it as <code>expected.pub</code>. Its fingerprint must match the one you typed on the cover.</li>
<li>Build the verifier from the Amber source: <code>make HOST=1</code>.</li>
<li>Run <code>build/host/edr-verify -d evidence -k expected.pub -K</code>. Every file must say PASS, and <code>edr-verify -d evidence -k expected.pub -K -j</code> must show the hashes above.</li>
</ol>
</section>`);

  return out.join('\n');
}
