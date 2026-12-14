/* Tamper wall: attempts logged by the decoy infotainment app on the target,
 * one tile per kind of attack (grouping in tamper.js), with every attempt
 * under a disclosure.  SPDX-License-Identifier: Apache-2.0 */
import { $, h } from './util.js';
import { groupAttempts, kindOf, mechanismOf } from './tamper.js';

const short = (t) => String(t || '').replace(/\/data\/edr\//g, '');
const plural = (n, one, many) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

function badge(m) {
  return h('span', {
    class: `mech${m.fromLog ? '' : ' docs'}`,
    title: m.fromLog ? `Tagged in the log: mech=${m.tag}` : 'The log line has no mechanism tag; this is the mechanism docs/security.md gives for this attack',
    text: m.fromLog ? m.text : `${m.text} (per the docs)`,
  });
}

export class Tamper {
  constructor() {
    this.tiles = $('tamper-tiles');
    this.sum = $('tamper-sum');
    this.raw = $('tamper-raw');
    this.list = $('tamper-list');
    this.empty = $('tamper-empty');
    this.visible = false;
    new IntersectionObserver((es) => { this.visible = es.some((e) => e.isIntersecting); if (this.visible) this.poll(); })
      .observe(document.querySelector('.tamper'));
    this.poll();
    setInterval(() => { if (this.visible && !document.hidden) this.poll(); }, 8000);
  }
  async poll() {
    if (this.busy) return;
    this.busy = true;
    let d;
    try { d = await (await fetch('/api/security')).json(); } catch (e) { d = { ok: false, available: true, error: e.message }; }
    this.busy = false;
    this.render(d);
  }
  render(d) {
    const msg = (t) => {
      this.tiles.replaceChildren(); this.list.replaceChildren(); this.raw.hidden = true; this.sum.textContent = '';
      this.empty.hidden = false; this.empty.textContent = t;
    };
    if (!d.available) return msg('Tamper attempts are read from the QNX target’s system log. This dashboard reads records from this computer, so there is no log to show. Set AMBER_SECURITY_CMD to read one.');
    if (!d.ok) return msg(`Can’t read the QNX target’s log: ${d.error}. Check that the target is running (host/qemu/run.sh).`);
    if (!d.attempts.length) return msg('No tamper attempts logged yet. The decoy infotainment app isn’t running on the QNX target yet. Once it is, each attempt to change or delete a record shows here.');
    this.empty.hidden = true;

    const groups = groupAttempts(d.attempts);
    const allowed = groups.reduce((n, g) => n + g.allowed, 0);
    const failed = groups.reduce((n, g) => n + g.failed, 0);
    const denied = d.attempts.length - allowed - failed;
    this.sum.className = `tamper-sum${allowed ? ' bad' : ''}`;
    this.sum.textContent = `${plural(d.attempts.length, 'attempt', 'attempts')} of ${plural(groups.length, 'kind', 'kinds')} in the newest log lines: `
      + `${denied.toLocaleString('en-US')} denied${allowed ? `, ${allowed.toLocaleString('en-US')} allowed` : ''}${failed ? `, ${failed.toLocaleString('en-US')} failed for another reason` : ''}.`;

    this.tiles.replaceChildren(...groups.map((g) => {
      const state = g.allowed ? 'allowed' : g.failed === g.count ? 'failed' : 'denied';
      const stamp = { allowed: 'Allowed', failed: 'Failed', denied: 'Denied' }[state];
      return h('li', { class: `tile ${state}` },
        h('div', { class: 'tile-top' },
          h('span', { class: `stamp${state === 'allowed' ? ' allowed' : state === 'failed' ? ' failed' : ''}`, text: stamp }),
          h('p', { class: 'tile-count' }, h('b', { text: g.count.toLocaleString('en-US') }), g.count === 1 ? ' attempt' : ' attempts')),
        h('h3', { text: g.label }),
        h('p', { class: 'tile-target', text: short(g.target) }),
        g.floods ? h('p', { class: 'tile-note', text: `Includes ${plural(g.floods, 'flood', 'floods')} of many opens at once; each flood counts as one attempt.` }) : null,
        h('p', { class: 'tile-errno' }, h('span', { text: g.errnos.join(', ') }),
          g.allowed && g.allowed < g.count ? h('span', { class: 'bad', text: ` ${g.allowed} allowed` }) : null),
        h('p', { class: 'tile-mech' }, g.mechs.length ? g.mechs.map(badge) : h('span', { class: 'mech none', text: 'Mechanism not known' })),
        g.last ? h('p', { class: 'tile-last', text: `Last seen ${g.last}` }) : null);
    }));

    this.raw.hidden = false;
    this.raw.querySelector('summary').textContent = `Show every attempt (${d.attempts.length.toLocaleString('en-US')})`;
    this.list.replaceChildren(...d.attempts.map((a) => {
      const m = mechanismOf(a, kindOf(a));
      const st = a.allowed ? 'Allowed' : a.blocked ? 'Denied' : 'Failed';
      return h('li', {},
        h('span', { class: `stamp${a.allowed ? ' allowed' : a.blocked ? '' : ' failed'}`, text: st }),
        h('span', { class: 'what' }, h('b', { text: `${kindOf(a).label} ` }), short(a.target),
          h('span', { text: `${a.result}${m ? `. ${m.fromLog ? m.text : `${m.text} (per the docs)`}` : ''}` })),
        a.time ? h('time', { text: a.time }) : h('span'));
    }));
  }
}
