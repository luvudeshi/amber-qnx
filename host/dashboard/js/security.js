/* Tamper wall: attempts logged by the decoy infotainment app on the target.
 * SPDX-License-Identifier: Apache-2.0 */
import { $, h } from './util.js';

const VERBS = {
  unlink: 'Delete', remove: 'Delete', rm: 'Delete', open: 'Open for writing', write: 'Write to', 'open(o_wronly)': 'Write to',
  'open(o_rdwr)': 'Write to', rename: 'Rename', truncate: 'Truncate', chmod: 'Change permissions of', chown: 'Change owner of',
  kill: 'Stop', mount: 'Remount', read: 'Read', devctl: 'Device command', shm_open: 'Open shared memory', link: 'Link', utime: 'Change the time of', mmap: 'Map for writing',
};
const verb = (a) => VERBS[a.toLowerCase()] || VERBS[a.toLowerCase().replace(/\(.*/, '')] || a;
const short = (t) => t.replace(/\/data\/edr\//g, '');

export class Tamper {
  constructor() {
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
    const msg = (t) => { this.list.replaceChildren(); this.empty.hidden = false; this.empty.textContent = t; };
    if (!d.available) return msg('Tamper attempts are read from the QNX target’s system log. This dashboard reads records from this computer, so there is no log to show. Set AMBER_SECURITY_CMD to read one.');
    if (!d.ok) return msg(`Can’t read the QNX target’s log: ${d.error}. Check that the target is running (host/qemu/run.sh).`);
    if (!d.attempts.length) return msg('No tamper attempts logged yet. The decoy infotainment app isn’t running on the QNX target yet. Once it is, each attempt to change or delete a record shows here.');
    this.empty.hidden = true;
    this.list.replaceChildren(...d.attempts.map((a) => h('li', {},
      h('span', { class: `stamp${a.blocked ? '' : ' allowed'}`, text: a.blocked ? 'Denied' : 'Allowed' }),
      h('span', { class: 'what' }, h('b', { text: `${verb(a.action)} ` }), short(a.target), h('span', { text: `${a.result}` })),
      a.time ? h('time', { text: a.time }) : h('span'))));
  }
}
