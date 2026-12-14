/* The amber shelf (every sealed record as a resin block, linked by its hash
 * chain) and the investigation sheet for the selected record.
 * SPDX-License-Identifier: Apache-2.0 */
import { $, h, hashFrag, groupHex, minus, reducedMotion } from './util.js';
import { pickRecord, recordKey, phaseLabel, pre10Series, isErased, isNum, finitePoints } from './records.js';
import { renderBlock, BLOCK } from './resin.js';
import { renderStillFrame, zeroIndex } from './scene.js';
import { LineChart, ChartGroup, runs, fillTable } from './chart.js';

const ZERO = '0'.repeat(64);

/* The recorder seals each crash twice: phase 1 at the trigger (so a power cut
 * during the pulse still leaves evidence) and phase 2 once the 250 ms delta-V window is recorded,
 * chained to phase 1. Each file is its own block; records.js picks between them.
 * crashFor gives the newest file of a crash, flagged when phase 2 hasn't landed. */
export function crashFor(records, seq) {
  const r = pickRecord(records, seq);
  return r ? { ...r, preOnly: r.phase === 'pre' } : null;
}

const thumbs = new Map();                     // crash key -> 4:3 canvas of the frozen frame
const tkey = (rec) => `${rec.seq}-${rec.time_zero_ms}`;  // the same for both phases of one crash

/* The 3D hall can draw a record's still itself (the same car and hall as its live crashes):
 * fn(rec, deliver) returns true if it will call deliver(canvas) later. */
let stillRenderer = null;
export function setStillRenderer(fn) { stillRenderer = fn; }

export function keepThumb(rec, canvas) {
  thumbs.set(tkey(rec), canvas);
  try { sessionStorage.setItem(`amber-frame-${tkey(rec)}`, canvas.toDataURL('image/jpeg', 0.82)); } catch {}
}
function thumbFor(rec, done) {
  if (thumbs.has(tkey(rec))) return thumbs.get(tkey(rec));
  let url = null;
  try { url = sessionStorage.getItem(`amber-frame-${tkey(rec)}`); } catch {}
  if (url) {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = img.width; c.height = img.height;
      c.getContext('2d').drawImage(img, 0, 0);
      thumbs.set(tkey(rec), c);
      done();
    };
    img.src = url;
    return null;
  }
  if (!rec.pre || !rec.pre.n || isErased(rec)) return null;
  if (stillRenderer && stillRenderer(rec, (c) => { if (c && !thumbs.has(tkey(rec))) keepThumb(rec, c); done(); })) return null;
  const c = renderStillFrame(rec);
  thumbs.set(tkey(rec), c);
  return c;
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

export class Shelf {
  constructor({ onSelect, verdict }) {
    this.list = $('shelf');
    this.onSelect = onSelect;
    this.verdict = verdict || (() => null);       // seq -> "Sealed within the 100 ms deadline" (phase 1; known for crashes sealed while watching)
    this.records = [];
    this.selected = null;
    this.landing = null;
  }

  set(d) {
    this.data = d;
    this.records = d.records || [];
    this.render();
  }

  summary() {
    const d = this.data;
    const el = $('shelf-sum');
    el.classList.remove('bad');
    if (!d) { el.textContent = 'Reading records'; return; }
    if (!d.ok) {
      el.textContent = `Can’t read the records: ${d.error || 'no answer'}. Check that the QNX target is running (host/qemu/run.sh), then check again.`;
      el.classList.add('bad');
      return;
    }
    const n = this.records.length;
    const bad = this.records.filter((r) => !r.ok).length;
    const parts = [];
    if (!n) { el.textContent = ''; return; }        // the empty slot on the ledge says it
    // a record is an event (record N); each has one or two sealed files
    const events = new Set(this.records.map((r) => r.seq)).size;
    const count = `${plural(events, 'record', 'records')} (${plural(n, 'sealed file', 'sealed files')})`;
    if (!bad) parts.push(`${count}, every signature and chain link verified.`);
    else parts.push(`${count}. ${plural(bad, 'file fails', 'files fail')} verification.`);
    const outcome = {
      'pre-only': 'Newest crash is sealed at the trigger only (phase 1).',
      corrupt: 'The store failed verification.',
    }[d.outcome];
    if (outcome) parts.push(outcome);
    if (d.outcome === 'corrupt') el.classList.add('bad');
    if (d.key_pinned) parts.push('Signing key pinned.');
    if (d.tmp_removed) parts.push(`${plural(d.tmp_removed, 'interrupted write was', 'interrupted writes were')} cleaned up.`);
    el.textContent = parts.join(' ');
  }

  render() {
    this.summary();
    const recs = this.records;
    const items = [];
    if (!recs.length && this.data?.ok) {
      items.push(h('li', { class: 'ghost' }, h('i', { 'aria-hidden': 'true' }),
        h('p', { text: 'No crashes recorded yet. Your first sealed record lands here: run a frontal or rear-end crash.' })));
    }
    recs.forEach((r, i) => {
      const prev = recs[i - 1];
      const linked = i === 0 ? r.prev_hash === ZERO || !r.prev_hash : prev && prev.hash === r.prev_hash;
      items.push(this.chain(r, linked, i === 0));
      items.push(this.block(r));
    });
    const sc = this.list.parentElement;
    // someone looking at the newest end stays there when records are added
    const atEnd = sc.scrollLeft + sc.clientWidth >= sc.scrollWidth - 8;
    this.list.replaceChildren(...items);
    if ((!this.shown || this.landing || atEnd) && recs.length) {   // open on (and land at) the newest end of the shelf
      this.shown = true;
      sc.scrollLeft = sc.scrollWidth;
    }
  }

  chain(r, linked, first) {
    const li = h('li', { class: `chain${linked ? '' : ' broken'}`, 'aria-hidden': 'true' });
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 54 24');
    svg.setAttribute('preserveAspectRatio', 'none');
    const stroke = linked ? '#5B6068' : '#B3261E';
    // two interlocking links; a broken chain has a gap
    svg.innerHTML = linked
      ? `<rect x="2" y="6" width="28" height="12" rx="6" fill="none" stroke="${stroke}" stroke-width="2.5"/><rect x="24" y="6" width="28" height="12" rx="6" fill="none" stroke="${stroke}" stroke-width="2.5"/>`
      : `<rect x="0" y="6" width="22" height="12" rx="6" fill="none" stroke="${stroke}" stroke-width="2.5"/><rect x="32" y="6" width="22" height="12" rx="6" fill="none" stroke="${stroke}" stroke-width="2.5"/>`;
    if (first) svg.style.opacity = '.55';
    li.append(svg, h('span', { class: 'frag', text: first ? 'Start' : linked ? hashFrag(r.prev_hash) : 'Broken' }));
    return li;
  }

  block(r) {
    const cv = h('canvas', { width: BLOCK.w, height: BLOCK.h });
    const erased = isErased(r);
    const dv = !erased && r.max_dv_kmh != null ? `${Math.abs(r.max_dv_kmh).toFixed(1)} km/h delta-V` : '';
    const flags = erased ? 'Erased; the chain still holds' : r.ok ? (r.locked ? 'Locked, airbag' : 'Not locked') : null;
    const phase = phaseLabel(r);
    const title = `Record ${r.seq}`;
    // the 100 ms deadline is the phase-1 seal's; an old single-file record carries it itself
    const onTime = r.ok && r.phase !== 'full' ? this.verdict(r.seq) : null;
    const key = recordKey(r);
    const label = `${title}${phase ? ', ' + phase : ''}. ${erased ? 'Erased. The vehicle data was removed and the hash chain was kept.' : r.ok ? 'Verified' : `Failed verification: ${r.status}`}. ${dv}. ${erased ? '' : flags || ''} ${onTime || ''}`;
    const b = h('button', {
      type: 'button', class: `block${this.landing === key ? ' landing' : ''}`, 'data-seq': r.seq,
      'data-file': key, 'data-phase': r.phase || '',
      'aria-pressed': String(this.selected === key), 'aria-label': label,
      onclick: () => this.select(key, true),
    }, cv, h('span', { class: 'cap' },
      h('b', {}, title, phase ? h('small', { class: 'phase', text: ` ${phase === 'phase 1' ? 'at the trigger' : 'full record'}` }) : null),
      r.ok || erased ? (dv ? h('span', { text: dv }) : null) : h('span', { class: 'bad', text: `Failed: ${r.status}` }),
      r.ok || erased ? h('span', { style: 'display:block', text: flags }) : null,
      onTime ? h('span', { class: 'on-time', text: onTime }) : null));
    const paint = () => renderBlock(cv, r, thumbFor(r, paint) || null);
    paint();
    return h('li', {}, b);
  }

  select(id, user) {
    const r = pickRecord(this.records, id);
    if (!r) return;
    this.selected = recordKey(r);
    for (const b of this.list.querySelectorAll('.block')) b.setAttribute('aria-pressed', String(b.dataset.file === this.selected));
    this.onSelect?.(r, user);
  }

  /** The block a crash lands on: its phase-2 file when there is one. */
  blockEl(seq) {
    const blocks = [...this.list.querySelectorAll(`.block[data-seq="${seq}"]`)];
    return blocks.find((b) => b.dataset.phase === 'full') || blocks[blocks.length - 1] || null;
  }

  /** Where the newest block will sit (for the drop). */
  slot(seq) {
    const b = this.blockEl(seq)?.querySelector('canvas');
    if (!b) return null;
    const sc = this.list.parentElement;
    return {
      rect: () => {
        const r = b.getBoundingClientRect();
        return { left: r.left + 3, top: r.top + 3, width: BLOCK.w - 6, height: BLOCK.body - 4 };
      },
      viewWidth: () => sc.getBoundingClientRect().right,
      scrollIn: () => {
        sc.scrollLeft = sc.scrollWidth;
        const r = b.getBoundingClientRect();
        if (r.bottom > innerHeight - 8 || r.top < 0) {
          window.scrollBy({ top: r.bottom - innerHeight + 24, behavior: reducedMotion() ? 'auto' : 'smooth' });
        }
      },
    };
  }
  land(seq) {
    this.landing = null;
    const b = this.blockEl(seq);
    if (!b) return;
    b.classList.remove('landing');
    if (!reducedMotion()) {
      b.animate([{ transform: 'translateY(-7px)' }, { transform: 'translateY(0)' }, { transform: 'translateY(-2px)' }, { transform: 'translateY(0)' }],
        { duration: 420, easing: 'ease-out' });
    }
  }
}

/* ------------------------------------------------------------------ */
/* investigation                                                       */
/* ------------------------------------------------------------------ */
const okIcon = '<svg viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="9" r="8" fill="#2A7347"/><path d="M5 9.3l2.6 2.6L13 6.5" fill="none" stroke="#fff" stroke-width="2"/></svg>';
const badIcon = '<svg viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="9" r="8" fill="#B3261E"/><path d="M6 6l6 6M12 6l-6 6" stroke="#fff" stroke-width="2"/></svg>';

export class Investigation {
  constructor() {
    const mk = (name, o) => new LineChart(document.querySelector(`[data-chart="${name}"]`), o);
    this.speed = mk('pre-speed', {
      title: 'Speed, km/h', name: 'Speed', color: '#2F5BD3', fmt: (v) => `${v.toFixed(1)} km/h`,
      y: (ys) => [0, Math.max(40, Math.ceil(Math.max(...ys, 1) / 20) * 20)], showX: false,
      vlines: [{ x: 0, label: 'Time zero' }], labelAt: 0, tailAfter: 0,
    });
    this.steer = mk('pre-steer', {
      title: 'Steering, degrees left', name: 'Steering', color: '#1A8C78', fmt: (v) => `${minus(v.toFixed(1))}°`,
      labelAt: 0, tailAfter: 0, xTicksNarrow: [[-4, '−4 s'], [-2, '−2'], [0, '0']],
      y: (ys) => { const m = Math.max(5, Math.ceil(Math.max(...ys.map(Math.abs), 1) / 5) * 5); return [Math.min(0, -m * 0.2), m]; },
      xTicks: [[-5, '−5 s'], [-4, '−4'], [-3, '−3'], [-2, '−2'], [-1, '−1'], [0, '0']],
      vlines: [{ x: 0 }],
    });
    this.slow = mk('pre10-speed', {
      title: 'Speed, km/h', name: 'Speed', color: '#2F5BD3', fmt: (v) => `${v.toFixed(1)} km/h`,
      y: (ys) => [0, Math.max(40, Math.ceil(Math.max(...ys, 1) / 20) * 20)],
      vlines: [{ x: 0, label: 'Time zero' }], labelAt: 0,
    });
    this.dv = mk('dv', {
      title: 'Delta-V, km/h (negative means slowing)', name: 'Delta-V', color: '#B8650F', fmt: (v) => `${minus(v.toFixed(1))} km/h`,
      y: (ys) => [Math.min(-30, Math.floor((Math.min(...ys) - 4) / 10) * 10), 2],
      xTicks: [[0, '0 ms'], [50, '50'], [100, '100'], [150, '150'], [200, '200'], [250, '250 ms']],
      xTicksNarrow: [[0, '0 ms'], [100, '100'], [200, '200 ms']],
      refs: [{ y: -8, label: 'Trigger, 8 km/h' }, { y: -25, label: 'Lock, 25 km/h' }],
    });
    this.preGroup = new ChartGroup([this.speed, this.steer], { fmtX: (x) => `${x <= 0 ? minus(x.toFixed(2)) : '+' + x.toFixed(2)} s from time zero` });
    this.slowGroup = new ChartGroup([this.slow], { fmtX: (x) => `${x <= 0 ? minus(x.toFixed(2)) : '+' + x.toFixed(2)} s from time zero` });
    this.dvGroup = new ChartGroup([this.dv], { fmtX: (x) => `${x} ms after time zero` });
    window.addEventListener('resize', () => { if (this.rec) { this.preGroup.draw(); this.slowGroup.draw(); this.dvGroup.draw(); } });
  }

  show(r, sealed) {
    this.rec = r;
    $('inv').hidden = false;
    const phase = phaseLabel(r);
    $('inv-title').textContent = phase ? `Record ${r.seq} ${phase}` : `Record ${r.seq}`;
    const v = $('inv-verdict');
    const erased = isErased(r);
    v.className = `verdict ${erased || r.ok ? 'ok' : 'bad'}`;
    v.innerHTML = erased || r.ok ? okIcon : badIcon;
    v.append(erased ? 'Erased. Vehicle data removed; hash chain kept.'
      : r.ok ? 'Signature and hash chain verified' : `Failed verification: ${r.status}`);
    const sl = $('inv-sealed');
    if (sealed && r.phase === 'full') sealed = `Phase 1 ${sealed.charAt(0).toLowerCase()}${sealed.slice(1)}`;  // the deadline is the phase-1 seal's
    sl.hidden = !sealed;
    sl.textContent = sealed || '';
    const link = $('inv-report');
    if (link) {
      link.href = `report.html?seq=${encodeURIComponent(r.seq)}${r.file ? `&file=${encodeURIComponent(r.file)}` : ''}`;
      link.setAttribute('aria-label', `Download the EDR report for record ${r.seq}${phase ? ` ${phase}` : ''}. Opens a printable page.`);
    }
    this.facts(r);
    this.charts(r);
  }

  facts(r) {
    const dl = $('inv-facts');
    const rows = [];
    const add = (k, val, cls) => rows.push(h('div', {}, h('dt', { text: k }), h('dd', { class: cls || '', text: val })));
    if (r.pre && r.pre.n && !isErased(r)) {
      const p = r.pre, z = zeroIndex(r);
      const num = (a, d, f = (v) => v.toFixed(d)) => (isNum(a?.[z]) ? f(a[z]) : 'Not recorded');
      add('Speed at impact (time zero)', num(p.speed_kmh, 1, (v) => `${v.toFixed(1)} km/h`));
      add('Largest change in speed', isNum(r.max_dv_kmh) ? `${minus(r.max_dv_kmh.toFixed(1))} km/h at ${r.max_dv_time_ms} ms` : 'Not recorded');
      let b = z;
      if (p.brake_on?.[z]) { while (b > 0 && p.brake_on[b - 1]) b--; }
      add('Brake', p.brake_on?.[z] ? `On from ${((r.time_zero_ms - p.t_ms[b]) / 1000).toFixed(2)} s before` : 'Off at time zero');
      add('ABS', p.abs_active?.[z] ? 'Active at time zero' : 'Not active');
      const st = p.steering_deg?.[z];
      add('Steering at time zero', isNum(st) ? `${minus(st.toFixed(1))}° ${st > 0.4 ? 'left' : st < -0.4 ? 'right' : ''}`.trim() : 'Not recorded');
      add('Driver belt', p.belt_driver?.[z] ? 'Buckled' : 'Unbuckled');
    }
    if (r.phase) add('Sealed', r.phase === 'pre' ? 'At the trigger (phase 1)' : 'Once the 250 ms delta-V window was recorded (phase 2)');
    const slowN = isErased(r) ? 0 : r.pre10 && r.pre10.n;
    add('10 Hz window', isErased(r) ? 'Erased' : slowN ? `${slowN} samples` : 'Not in this record');
    add('Airbag', r.airbag ? 'Threshold reached (simulated)' : 'Below the threshold (simulated)');
    add('Record lock', r.locked ? 'Locked, can’t be overwritten' : 'Not locked');
    add('Ignition cycle', String(r.ignition_cycle ?? ''));
    add('Hash', groupHex(r.hash), 'small');
    add(r.phase === 'full' ? 'Previous hash (phase 1)' : 'Previous record hash', !r.prev_hash || r.prev_hash === ZERO ? 'Start of chain' : groupHex(r.prev_hash), 'small');
    if (r.signer) add('Signed by key', groupHex(r.signer, 12), 'small');
    dl.replaceChildren(...rows);
  }

  charts(r) {
    const p = isErased(r) ? null : r.pre;
    const show = !!(p && p.n);
    $('pre-group').hidden = !show;
    $('dv-group').hidden = !r.dv_kmh;
    if (show) {
      const xs = p.t_ms.map((t) => (t - r.time_zero_ms) / 1000);
      const bands = runs(xs, p.brake_on, 0.01);
      const xmax = Math.max(0.05, xs[xs.length - 1]);
      const [sx, sy] = finitePoints(xs, p.speed_kmh);          // a null value is a gap, not a zero
      const [tx, ty] = finitePoints(xs, p.steering_deg);
      this.speed.set({ xs: sx, ys: sy, bands, x: [-5, xmax] });
      this.steer.set({ xs: tx, ys: ty, bands, x: [-5, xmax] });
      this.preGroup.extras = (x) => {
        const i = xs.indexOf(sx[this.speed.nearest(x)]);
        return [p.brake_on?.[i] ? 'Brake on' : 'Brake off'];
      };
      const rows = [];
      // every 0.5 s, then every 0.1 s over the last 1.5 s where braking and steering change
      const at = [];
      for (let k = -50; k <= -15; k += 5) at.push(k / 10);
      for (let k = -14; k <= 0; k++) at.push(k / 10);
      for (const t of at) {
        const j = xs.findIndex((x) => Math.abs(x - t) <= 0.02);
        if (j < 0) continue;
        const f = (v, d) => (isNum(v) ? minus(v.toFixed(d)) : '–');
        rows.push([minus(t.toFixed(1)), f(p.speed_kmh[j], 1), f(p.steering_deg[j], 1), p.brake_on?.[j] ? 'On' : 'Off', p.abs_active?.[j] ? 'On' : 'Off', p.belt_driver?.[j] ? 'Buckled' : 'Unbuckled']);
      }
      fillTable($('pre-table'), ['Seconds from time zero', 'Speed, km/h', 'Steering, °', 'Brake', 'ABS', 'Belt'], rows);
    }
    if (r.dv_kmh) {
      const [xs, ys] = finitePoints(r.dv_kmh.map((_, i) => i * 10), r.dv_kmh);
      // a complete record: label its maximum delta-V at its own point, not the
      // value at the end of the 250 ms window
      const peak = r.phase === 'full' && isNum(r.max_dv_kmh) && r.max_dv_time_ms != null;
      this.dv.o.labelAt = peak ? r.max_dv_time_ms : null;
      this.dv.o.labelFmt = peak ? (v) => `Max ${minus(v.toFixed(1))}` : null;
      this.dv.set({ xs, ys, x: [0, 250] });
      fillTable($('dv-table'), ['ms after time zero', 'Delta-V, km/h'], r.dv_kmh.map((v, i) => [String(i * 10), isNum(v) ? minus(v.toFixed(2)) : '–']));
    }
    const slow = isErased(r) ? null : pre10Series(r);
    this.slowSeries = slow;
    $('pre10-group').hidden = !slow;
    if (slow) {
      this.slow.o.xTicks = slow.ticks.map((t, i) => [t, t === 0 ? '0' : minus(t.toFixed(0)) + (i === 0 ? ' s' : '')]);
      this.slow.set({ xs: slow.xs, ys: slow.ys, bands: runs(slow.xs, slow.brake, 0.1), x: slow.x });
      this.slowGroup.extras = (x) => {
        const i = this.slow.nearest(x);
        return [slow.brake[i] ? 'Brake on' : 'Brake off'];
      };
      fillTable($('pre10-table'), ['Seconds from time zero', 'Speed, km/h', 'Brake'],
        slow.rows.map((row) => [minus(row.t.toFixed(2)), row.speed.toFixed(1), row.brake ? 'On' : 'Off']));
    }
  }

  /** Point the charts at a fact's source: "pre.speed_kmh[485]", "dv_kmh[10]", "max_dv_kmh". */
  highlight(source) {
    for (const c of [this.speed, this.steer, this.slow, this.dv]) c.hi = null;
    const r = this.rec;
    if (source && r) {
      const t = (i) => (r.pre.t_ms[i] - r.time_zero_ms) / 1000;
      let m;
      if ((m = source.match(/pre\.(\w+)\[(\d+)(?:\.\.(\d+))?\]/)) && r.pre) {
        const [, field, a, b] = m;
        const chart = field === 'steering_deg' ? this.steer : this.speed;
        chart.hi = b != null ? { x0: t(+a), x1: t(+b) } : field === 'speed_kmh' || field === 'steering_deg' ? { x: t(+a) } : { x0: t(+a) - 0.03, x1: t(+a) + 0.03 };
      } else if ((m = source.match(/^dv_kmh\[(\d+)\]/))) {
        this.dv.hi = { x: +m[1] * 10 };
      } else if (/max_dv/.test(source)) {
        this.dv.hi = { x: r.max_dv_time_ms };
      } else if (/^dv_kmh$/.test(source)) {
        this.dv.hi = { x0: 0, x1: 250 };
      } else if (/pre\.n|pre\.t_ms/.test(source) && r.pre) {
        this.speed.hi = { x0: -5, x1: 0.15 };
      } else if (/pre10/.test(source) && this.slowSeries) {
        const xs = this.slowSeries.xs;
        this.slow.hi = { x0: xs[0], x1: xs[xs.length - 1] };
      }
    }
    this.preGroup.draw(); this.slowGroup.draw(); this.dvGroup.draw();
  }
}
