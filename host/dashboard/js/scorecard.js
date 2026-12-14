/* Power-cut test: the plug-pull campaign's scorecard. Counts first, then one
 * small resin cell per run in run order. Outcomes only: never plotted against
 * the kill delay, and no timings at all.
 * SPDX-License-Identifier: Apache-2.0 */
import { $, h } from './util.js';
import { fillTable } from './chart.js';
import { OUTCOME, PHASE1, describeDisk } from './plugpull.js';

const SCENARIO = {
  frontal: 'frontal crash', 'rear-end': 'rear-end crash', 'hard-brake': 'emergency stop', pothole: 'pothole', highway: 'highway drive', idle: 'parked car',
};
const ORDER = ['full', 'pre-only', 'absent', 'corrupt'];
const plural = (n, one, many) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
const day = (d) => {
  const t = Date.parse(`${d}T12:00:00Z`);
  return Number.isNaN(t) ? d : new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
};
const CHECK = '<svg viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="9" r="8.2" fill="currentColor"/><path d="M5 9.3l2.6 2.6L13 6.4" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const CROSS = '<svg viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="9" r="8.2" fill="currentColor"/><path d="M6 6l6 6M12 6l-6 6" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round"/></svg>';
const icon = (svg) => { const s = h('span', { class: 'pc-icon' }); s.innerHTML = svg; return s; };

export function runLabel(r) {
  const o = OUTCOME[r.verdict] || OUTCOME.corrupt;
  const p = r.phase1 ? PHASE1[r.phase1] : 'Phase 1 not readable';
  return `Run ${r.run}: ${o.word.toLowerCase()}. ${p}.`;
}

export class Scorecard {
  constructor() {
    this.root = $('powercut');
    this.body = $('pc-body');
    this.state = $('pc-state');
    this.visible = false;
    this.last = '';
    this.focusRun = null;
    new IntersectionObserver((es) => { this.visible = es.some((e) => e.isIntersecting); if (this.visible) this.poll(); }).observe(this.root);
    this.poll();
    this.timer = setInterval(() => this.tick(), 5000);
    this.ticks = 0;
  }

  tick() {
    // in progress: every 5 s; otherwise look for a new campaign every 30 s
    this.ticks += 1;
    if (!this.visible || document.hidden) return;
    if (this.data?.inProgress || this.ticks % 6 === 0) this.poll();
  }

  async poll() {
    if (this.busy) return;
    this.busy = true;
    let d;
    try { d = await (await fetch('/api/scorecard')).json(); } catch (e) { d = { ok: false, available: true, error: `the dashboard server didn’t answer (${e.message})` }; }
    this.busy = false;
    const key = JSON.stringify(d);
    if (key === this.last) return;
    this.last = key;
    this.data = d;
    this.render(d);
  }

  render(d) {
    const tableOpen = this.body.querySelector('details')?.open || false;
    const active = document.activeElement;
    const refocus = active && this.body.contains(active) && active.classList.contains('pc-cell') ? Number(active.dataset.run) : null;
    this.root.classList.toggle('running', !!d.inProgress);

    if (!d.ok) {
      this.setState('');
      this.body.replaceChildren(h('p', { class: 'pc-error', text: `Can’t read the power-cut results: ${d.error || 'no answer'}.` }));
      return;
    }
    if (!d.available) {
      this.setState('');
      this.body.replaceChildren(h('div', { class: 'pc-empty' },
        h('p', { class: 'pc-headline' }, 'Not run yet.'),
        h('p', {}, 'Run ', h('code', { text: 'host/qemu/campaign.sh' }),
          ' to cut the power during a crash again and again and score what is left on disk each time. Results show here as the runs finish.')));
      return;
    }

    const runs = d.runs || 0;
    const planned = d.runs_planned;
    if (d.inProgress) this.setState(`Running: ${runs} of ${planned} power cuts done. This updates every 5 seconds.`, true);
    else if (d.finished && d.finished_day) this.setState(`Finished ${day(d.finished_day)}`);
    else this.setState(planned != null && runs < planned ? `Stopped after ${runs} of ${planned} power cuts` : '');

    const kids = [this.headline(d), this.context(d)];
    if (runs) kids.push(h('div', { class: 'pc-split' }, this.outcomes(d), this.deadline(d)));
    kids.push(this.strip(d, tableOpen));
    if (d.warnings?.length) kids.push(h('ul', { class: 'pc-warn' }, d.warnings.map((w) => h('li', { text: w }))));
    kids.push(h('p', { class: 'pc-source' },
      `${d.counter === 'campaign.py' ? 'Counted by host/plug-pull/campaign.py' : 'Counted by the dashboard server, the way campaign.py counts'} from `,
      h('code', { text: `${d.where || d.campaign}/verdicts.txt` }), '.'));
    this.body.replaceChildren(...kids);
    if (refocus != null) this.body.querySelector(`.pc-cell[data-run="${refocus}"]`)?.focus();
  }

  setState(text, live = false) {
    this.state.replaceChildren(...(live ? [h('i', { 'aria-hidden': 'true' })] : []), text);
    this.state.classList.toggle('live', live);
  }

  headline(d) {
    const runs = d.runs || 0;
    const bad = d.corrupt || 0;
    const cuts = d.inProgress ? `${runs} of ${plural(d.runs_planned, 'power cut', 'power cuts')} so far. ` : `${plural(runs, 'power cut', 'power cuts')}. `;
    const verdict = h('span', { class: `pc-verdict ${bad ? 'bad' : 'ok'}` }, icon(bad ? CROSS : CHECK), `${plural(bad, 'corrupt record', 'corrupt records')}.`);
    if (!runs) return h('p', { class: 'pc-headline' }, cuts);
    return h('p', { class: 'pc-headline' }, cuts, verdict);
  }

  context(d) {
    const disk = describeDisk(d.disk, d.qemu_drive);
    const scn = d.scenario ? `Each run drives a ${SCENARIO[d.scenario] || d.scenario} and cuts the power at a random moment after the crash starts.` : 'Each run cuts the power at a random moment after a crash starts.';
    return h('div', { class: 'pc-context' },
      h('p', { text: scn }),
      h('p', { class: `pc-disk${disk.honest === false ? ' caveat' : ''}` }, h('b', { text: 'Disk: ' }), disk.text.replace(/^Disk: /, '')));
  }

  outcomes(d) {
    const count = { full: d.full, 'pre-only': d.pre_only, absent: d.absent, corrupt: d.corrupt };
    return h('div', { class: 'pc-group' },
      h('h3', { text: 'What was on disk after each cut' }),
      h('dl', { class: 'pc-counts' }, ORDER.map((v) => h('div', { class: v === 'corrupt' && count[v] ? 'bad' : '' },
        h('dt', {}, h('span', { class: `pc-swatch ${v}`, 'aria-hidden': 'true' }), h('span', {}, h('b', { text: OUTCOME[v].word }), h('small', { text: OUTCOME[v].why }))),
        h('dd', { text: String(count[v] ?? 0) })))));
  }

  deadline(d) {
    const rows = [
      ['ON_TIME', 'Sealed on time', d.phase1_on_time, ''],
      ['LATE', 'Sealed late', d.phase1_late, d.phase1_late ? 'bad' : ''],
      ['NONE', 'Verdict not logged', d.phase1_none, ''],
    ];
    if (d.phase1_failed) rows.push(['FAILED', 'Seal failed', d.phase1_failed, 'bad']);
    return h('div', { class: 'pc-group' },
      h('h3', { text: 'Phase 1 deadline, 100 ms' }),
      h('dl', { class: 'pc-counts plain' }, rows.map(([, word, n, cls]) => h('div', { class: cls },
        h('dt', {}, h('span', {}, h('b', { text: word }))), h('dd', { text: String(n ?? 0) })))),
      h('p', { class: 'pc-note', text: 'Verdict not logged: the power went before the recorder wrote the deadline verdict to its log. What survived on disk is counted on the left.' }));
  }

  strip(d, tableOpen) {
    const per = d.perRun || [];
    const todo = d.inProgress && d.runs_planned > per.length ? d.runs_planned - per.length : 0;
    const fig = h('figure', { class: 'pc-strip-wrap' });
    fig.append(h('figcaption', { text: d.inProgress ? 'Every power cut so far, in run order' : 'Every power cut, in run order' }));
    if (!per.length && !todo) {
      fig.append(h('p', { class: 'pc-note', text: 'No runs have finished yet.' }));
      return fig;
    }
    const tip = h('div', { class: 'tip pc-tip', hidden: true, 'aria-hidden': 'true' });
    // groups of ten wrap as a unit, so a row never breaks mid-group; the
    // groups are generic boxes, so the cells are still one list to a screen reader
    const ol = h('div', { class: 'pc-strip', role: 'list', 'aria-label': `${per.length} runs, oldest first. Use the arrow keys to move between runs.` });
    const cells = per.map((r, i) => {
      const late = r.phase1 === 'LATE' || r.phase1 === 'FAILED';
      return h('span', {
        role: 'listitem', class: `pc-cell ${OUTCOME[r.verdict] ? r.verdict : 'corrupt'}${late ? ' late' : ''}`, tabindex: i === 0 ? '0' : '-1', 'data-run': String(r.run),
      }, h('span', { class: 'vh', text: runLabel(r) }));
    });
    for (let k = 0; k < todo; k++) cells.push(h('span', { class: 'pc-cell planned', 'aria-hidden': 'true' }));
    for (let i = 0; i < cells.length; i += 10) ol.append(h('div', { class: 'pc-ten' }, cells.slice(i, i + 10)));
    const show = (cell) => {
      const r = per.find((x) => String(x.run) === cell?.dataset.run);
      if (!r) { tip.hidden = true; return; }
      const o = OUTCOME[r.verdict] || OUTCOME.corrupt;
      tip.replaceChildren(h('p', { class: 't', text: `Run ${r.run} of ${d.runs_planned ?? per.length}` }),
        h('p', { class: 'r' }, h('b', { text: o.word })), h('p', { text: r.phase1 ? PHASE1[r.phase1] : 'Phase 1 not readable' }));
      tip.hidden = false;
      const box = fig.getBoundingClientRect(), c = cell.getBoundingClientRect();
      const x = c.left - box.left + c.width / 2;
      tip.style.left = `${x}px`;
      tip.style.top = `${c.top - box.top}px`;
      tip.classList.toggle('flip', x > box.width - 170);
    };
    ol.addEventListener('mouseover', (e) => show(e.target.closest('.pc-cell[data-run]')));
    ol.addEventListener('mouseleave', () => { if (!ol.contains(document.activeElement)) tip.hidden = true; });
    ol.addEventListener('focusin', (e) => show(e.target.closest('.pc-cell[data-run]')));
    ol.addEventListener('focusout', (e) => { if (!ol.contains(e.relatedTarget)) tip.hidden = true; });
    ol.addEventListener('keydown', (e) => {
      const cells = [...ol.querySelectorAll('.pc-cell[data-run]')];
      const i = cells.indexOf(document.activeElement);
      if (i < 0) return;
      const j = { ArrowRight: i + 1, ArrowLeft: i - 1, ArrowDown: i + 10, ArrowUp: i - 10, Home: 0, End: cells.length - 1 }[e.key];
      if (e.key === 'Escape') { tip.hidden = true; return; }
      if (j == null) return;
      e.preventDefault();
      const next = cells[Math.max(0, Math.min(cells.length - 1, j))];
      cells[i].tabIndex = -1; next.tabIndex = 0; next.focus();
    });
    fig.append(ol, tip);
    fig.append(h('p', { class: 'pc-key' },
      h('span', { class: 'key' }, h('span', { class: 'pc-swatch late-key', 'aria-hidden': 'true' }), 'Underlined: phase 1 sealed late or failed'),
      todo ? h('span', { class: 'key' }, h('span', { class: 'pc-swatch planned', 'aria-hidden': 'true' }), 'Not run yet') : null,
      h('span', { class: 'key', text: 'Grouped in tens' })));
    const det = h('details', { class: 'table-twin' }, h('summary', { text: 'Show as table' }), h('div'));
    det.open = tableOpen;
    fillTable(det, ['Run', 'What was on disk', 'Phase 1 deadline'],
      per.map((r) => [String(r.run), (OUTCOME[r.verdict] || OUTCOME.corrupt).word, r.phase1 ? PHASE1[r.phase1] : 'Not readable']));
    fig.append(det);
    return fig;
  }
}
