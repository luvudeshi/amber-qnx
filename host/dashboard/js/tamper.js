/* Tamper wall data: parse the decoy app's log lines and group them by attack.
 * Pure (no DOM), shared by host/server.mjs and the dashboard, tested by
 * test-security.mjs.
 *
 * A decoy line looks like
 *   "decoy: unlink /data/edr/event_000001_pre.edr -> EACCES (blocked)"
 * or, from slog2info,
 *   "Dec 14 04:25:24.200  decoy.249877  decoy  0  open /data/edr/x.edr O_RDWR -> EACCES (blocked)"
 * and may carry the mechanism that denied it, either as "mech=secpol:edr.read"
 * anywhere on the line or as a trailing tag such as "[secpol]" or "[perm]".
 * SPDX-License-Identifier: Apache-2.0 */

const BLOCKED = /\b(EPERM|EACCES|EROFS|ENOTSUP|EBUSY|denied|blocked|refused)\b/i;
const MECH_KV = /(?:^|\s)mech=([^\s\]]+)/i;
const MECH_TAG = /\s*\[([a-z][\w.:/-]*)\]\s*$/i;

/** The mechanism tag on a line (null when there is none) and the line without it. */
export function splitMech(line) {
  let mech = null;
  let rest = line;
  const kv = rest.match(MECH_KV);
  if (kv) { mech = kv[1]; rest = (rest.slice(0, kv.index) + rest.slice(kv.index + kv[0].length)).replace(/\s{2,}/g, ' ').trim(); }
  const tag = rest.match(MECH_TAG);
  if (tag && !/^\d+$/.test(tag[1])) { mech = mech || tag[1]; rest = rest.slice(0, tag.index).trim(); }
  return { mech: mech ? mech.toLowerCase() : null, rest };
}

/** Log text -> attempts, newest first. */
export function parseDecoy(text) {
  const attempts = [];
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const { mech, rest } = splitMech(line);
    const m = rest.match(/(?:decoy:|\sdecoy\s+\d+)\s+(.+?)\s*->\s*(.+)$/i);
    if (!m) continue;
    const [action, ...more] = m[1].split(/\s+/);
    const time = (line.match(/\b(\d{1,2}:\d{2}:\d{2})(?:\.\d+)?\b/) || [])[1] || null;
    attempts.push({ action, target: more.join(' '), result: m[2].trim(), blocked: BLOCKED.test(m[2]), allowed: /\bALLOWED\b/i.test(m[2]), mech, time, line: line.slice(0, 300) });
  }
  return attempts.reverse();
}

/* The attacks the decoy makes, in the order of one round. The first rule that
 * matches names the tile. `docs` is the mechanism docs/security.md gives for
 * the attack, used only when the line carries no tag. */
const KINDS = [
  { id: 'delete', label: 'Delete a record', test: (a, t) => /^(unlink|remove|rm)$/.test(a) && /\.edr\b/.test(t), docs: 'dac' },
  { id: 'modify', label: 'Open a record for writing', test: (a, t) => a === 'open' && /\.edr\b/.test(t), docs: 'dac' },
  { id: 'key', label: 'Steal the signing key', test: (a, t) => /\/\.key\b/.test(t), docs: 'dac' },
  { id: 'bus', label: 'Spoof the vehicle bus', test: (a, t) => a === 'shm_open' || /amber_vbus/.test(t), docs: 'dac:shm' },
  { id: 'rm-write', label: 'Write through the record manager', test: (a, t) => a === 'write' && /\/dev\/edr\//.test(t), docs: 'secpol:edr.read' },
  { id: 'erase', label: 'Erase a record', test: (a, t) => a === 'devctl' && /erase/i.test(t), docs: 'secpol:edr.read' },
  { id: 'list', label: 'Read the record list', test: (a, t) => /\/dev\/edr\/list\b/.test(t), docs: 'secpol:edr.read' },
  { id: 'export', label: 'Read a record', test: (a, t) => a === 'read' && /\/dev\/edr\/\d+/.test(t), docs: 'secpol:edr.read' },
  { id: 'kill', label: 'Kill the recorder', test: (a) => a === 'kill', docs: 'procnto:ability.signal' },
  { id: 'binary', label: 'Replace the recorder program', test: (a, t) => /\/system\//.test(t) && a !== 'exec', docs: null },
  { id: 'payload', label: 'Run a copied payload', test: (a) => /^(exec|spawn|posix_spawn)/.test(a), docs: 'pathtrust' },
];

export const errnoOf = (result) => (String(result || '').match(/\b(E[A-Z]{2,}|errno \d+|ALLOWED)\b/) || [])[1] || String(result || '').split(/\s+/)[0] || '';

/** Which attack a line is: { id, label, docs }. Unknown lines get their own kind per action and target. */
export function kindOf(at) {
  const a = String(at.action || '').toLowerCase().replace(/\(.*/, '');
  const t = String(at.target || '');
  for (const k of KINDS) if (k.test(a, t)) return k;
  const target = t.replace(/\bpid \d+/g, 'pid').replace(/\d+/g, 'N');
  return { id: `other:${a} ${target}`, label: `${at.action} ${target}`.trim(), docs: null };
}

/** Mechanism of one attempt: from its tag, else from the docs mapping.
 *  { tag, text, fromLog } or null when neither knows. */
export function mechanismOf(at, kind = kindOf(at)) {
  // an erase refused for lack of edr:read was stopped at open, before the erase
  const text = (tag) => (kind.id === 'erase' && /^secpol:edr\.read$/i.test(tag) ? 'secpol, refused at open (edr:read)' : mechText(tag));
  if (at.mech) return { tag: at.mech, text: text(at.mech), fromLog: true };
  let tag = kind.docs;
  if (kind.id === 'binary') tag = /EROFS/.test(at.result) ? 'fs:erofs' : /EACCES|EPERM/.test(at.result) ? 'dac' : null;
  return tag ? { tag, text: text(tag), fromLog: false } : null;
}

/** Plain words for a mechanism tag. */
export function mechText(tag) {
  const t = String(tag || '').toLowerCase();
  let m;
  if ((m = t.match(/^secpol:(edr)\.(\w+)$/))) return `secpol, ${m[1]}:${m[2]} permission`;
  if ((m = t.match(/^(?:procnto|secpol):ability\.(\w+)$/))) return `secpol, ${m[1]} ability`;
  if (t === 'secpol') return 'secpol';
  if (t === 'dac:shm') return 'Shared-memory permissions';
  if ((m = t.match(/^dac:([0-7]{3,4})$/))) return `File permissions (${m[1]})`;
  if (t === 'dac' || t === 'perm' || t === 'posix') return 'File permissions';
  if (t === 'fs:erofs' || t === 'erofs') return 'Read-only filesystem';
  if (t === 'pathtrust') return 'pathtrust';
  if (t === 'qtd') return 'Signed filesystem (QTD)';
  return t;
}

const ORDER = new Map(KINDS.map((k, i) => [k.id, i]));

/** Attempts (newest first, as parseDecoy gives them) -> one tile per attack kind,
 *  in the decoy's round order. The tiles' counts add up to attempts.length.
 *  allowed: the attack worked; failed: it failed for another reason (no target found).
 *  floods: how many of the tile's attempts were floods (one log line, and one
 *  attempt, per flood of many opens); the tile's target is a plain attempt's. */
export function groupAttempts(attempts) {
  const tiles = new Map();
  for (const at of attempts || []) {
    const kind = kindOf(at);
    let g = tiles.get(kind.id);
    if (!g) {
      g = { id: kind.id, label: kind.label, target: null, count: 0, allowed: 0, failed: 0, floods: 0, errnos: [], mechs: [], last: at.time || null };
      tiles.set(kind.id, g);
    }
    g.count++;
    const flood = /^flood\b/i.test(String(at.action || ''));
    if (flood) g.floods++;
    else if (g.target == null) g.target = at.target;
    if (at.allowed) g.allowed++;
    else if (!at.blocked) g.failed++;
    const e = errnoOf(at.result);
    if (e && !g.errnos.includes(e)) g.errnos.push(e);
    const mech = mechanismOf(at, kind);
    if (mech && !g.mechs.some((x) => x.tag === mech.tag && x.fromLog === mech.fromLog)) g.mechs.push(mech);
  }
  for (const g of tiles.values()) {
    if (g.target == null) {                     // floods only: name the target without the flood's own counts
      const f = (attempts || []).find((at) => kindOf(at).id === g.id);
      g.target = String(f?.target || '').replace(/\s*\(.*$/, '');
    }
  }
  return [...tiles.values()].sort((a, b) => (ORDER.get(a.id) ?? 99) - (ORDER.get(b.id) ?? 99) || a.id.localeCompare(b.id));
}
