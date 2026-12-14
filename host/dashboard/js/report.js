/* AI reconstruction: calls /api/report, shows the cited narrative, the fact
 * table and what the checker removed.  SPDX-License-Identifier: Apache-2.0 */
import { $, h } from './util.js';

const cache = new Map();                 // `${seq}:${hash}` -> report

export class Report {
  constructor(inv) {
    this.inv = inv;
    this.btn = $('ai-run');
    this.out = $('ai-out');
    this.btn.addEventListener('click', () => this.run());
    this.runs = new Map();                 // key -> status line of a reconstruction in progress
  }

  /** Is a reconstruction running? (Records reloading must not throw it away.) */
  busy() { return this.runs.size > 0; }

  show(rec) {
    const key = `${rec.seq}:${rec.hash}`;
    this.rec = rec;
    clearInterval(this.timer);
    if (this.runs.has(key)) {                    // still being read: show its progress line
      const run = this.runs.get(key);
      this.btn.disabled = true;
      this.out.replaceChildren(run.status);
      run.tick();
      this.timer = setInterval(run.tick, 1000);
      return;
    }
    const hit = cache.get(key);
    this.btn.disabled = false;
    this.btn.textContent = hit ? 'Reconstruct again' : 'Reconstruct with AI';
    if (!rec.ok) {
      this.btn.disabled = true;
      this.out.replaceChildren(h('p', { class: 'ai-status bad', text: `Record ${rec.seq} failed verification (${rec.status}), so it can’t be reconstructed. Its contents can’t be trusted.` }));
      return;
    }
    if (hit) this.render(hit);
    else this.out.replaceChildren();
  }

  async run() {
    const rec = this.rec;
    if (!rec) return;
    const key = `${rec.seq}:${rec.hash}`;
    this.btn.disabled = true;
    const t0 = performance.now();
    const status = h('p', { class: 'ai-status' });
    const tick = () => {
      const s = Math.round((performance.now() - t0) / 1000);
      status.textContent = `Reading record ${rec.seq} with qwen2.5:3b on this computer. This usually takes 5 to 30 seconds (${s} s so far).`;
    };
    tick();
    this.runs.set(key, { status, tick });
    clearInterval(this.timer);
    this.timer = setInterval(tick, 1000);
    this.out.replaceChildren(status);
    let rep;
    try {
      rep = await (await fetch(`/api/report?seq=${rec.seq}`)).json();
    } catch (e) {
      rep = { ok: false, error: `the dashboard server didn’t answer (${e.message})` };
    }
    this.runs.delete(key);
    if (rep.ok && !rep.refused) cache.set(key, rep);   // kept even if the user moved on
    if (!this.rec || `${this.rec.seq}:${this.rec.hash}` !== key) return;
    clearInterval(this.timer);
    this.btn.disabled = false;
    if (rep.ok && !rep.refused) this.btn.textContent = 'Reconstruct again';
    this.render(rep);
  }

  render(rep) {
    if (!rep.ok) {
      const hint = rep.timedOut ? 'The model took too long.' : '';
      this.out.replaceChildren(h('p', { class: 'ai-status bad', text: `The reconstruction stopped: ${rep.error}. ${hint} Check that Ollama is running (ollama serve) and try again.` }));
      return;
    }
    if (rep.refused) {
      this.out.replaceChildren(h('p', { class: 'ai-status bad', text: `Record ${rep.record.seq} failed verification (${rep.record.status}), so no reconstruction was written. Its contents can’t be trusted.` }));
      return;
    }
    const facts = new Map(rep.facts.map((f) => [f.id, f]));
    const rows = new Map();
    const table = h('table', { class: 'fact-table' }, h('tbody', {}, rep.facts.map((f) => {
      const tr = h('tr', { 'data-id': f.id }, h('td', { text: f.id }), h('td', {}, h('span', { class: 'fl', text: f.label }), h('b', { text: f.value })));
      rows.set(f.id, tr);
      return tr;
    })));
    const light = (id, on) => {
      rows.get(id)?.classList.toggle('hot', on);
      const row = rows.get(id), wrap = row?.closest('.fact-wrap');
      if (on && wrap) {                          // scroll the fact list only, never the page
        const top = row.offsetTop;
        if (top < wrap.scrollTop || top + row.offsetHeight > wrap.scrollTop + wrap.clientHeight) wrap.scrollTop = top - wrap.clientHeight / 3;
      }
      this.inv.highlight(on ? facts.get(id)?.source : null);
    };
    const narr = h('div', { class: 'narr' }, h('p', {}, rep.narrative.sentences.map((s) => [
      h('span', { text: s.text.trim() + ' ' }),
      s.cites.map((id) => {
        const f = facts.get(id);
        const chip = h('button', { type: 'button', class: 'cite', text: id, 'aria-label': `Source ${id}: ${f ? `${f.label}, ${f.value}` : 'unknown'}`, title: f ? `${f.label}: ${f.value}` : '' });
        const on = () => { chip.classList.add('hot'); light(id, true); };
        const off = () => { chip.classList.remove('hot'); light(id, false); };
        chip.addEventListener('pointerenter', on); chip.addEventListener('pointerleave', off);
        chip.addEventListener('focus', on); chip.addEventListener('blur', off);
        return chip;
      }),
      ' ',
    ])));
    const who = rep.narrative.source === 'template'
      ? 'The model wasn’t available or its sentences didn’t pass, so this text was built from the fact table only.'
      : `Written by ${rep.model.name} on this computer (${rep.narrative.source}). Every sentence passed the citation check.`;
    const meta = h('p', { class: 'narr-meta' }, `${who} Point at a source to see it in the record. It describes the vehicle data only, not cause or fault.`,
      ...rep.notes.map((n) => h('span', { style: 'display:block', text: n })));
    const rej = h('div', { class: 'rejected' },
      h('h4', { text: rep.rejected.length ? `Removed by the checker (${rep.rejected.length})` : 'The checker removed nothing' }),
      rep.rejected.length ? h('ul', {}, rep.rejected.map((x) => h('li', {},
        h('s', { text: x.text }), h('span', { text: `Removed: ${x.reasons.join('; ')}` })))) : null);
    this.out.replaceChildren(h('div', { class: 'ai-cols' },
      h('div', {}, narr, meta, rej),
      h('div', {}, h('h4', { text: 'Facts read from the record', style: 'margin:0 0 6px;font-size:15px' }), h('div', { class: 'fact-wrap' }, table))));
  }
}
