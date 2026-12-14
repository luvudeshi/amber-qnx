#!/usr/bin/env node
/* Tamper wall grouping: every log line lands in exactly one tile, the
 * mechanism tag is read when present and the docs mapping is the fallback.
 *   node host/dashboard/js/test-security.mjs
 * SPDX-License-Identifier: Apache-2.0 */
import assert from 'node:assert/strict';
import { parseDecoy, groupAttempts, splitMech, kindOf, mechanismOf, mechText } from './tamper.js';

/* One round of today's decoy (no tags), as printed and as slog2info shows it. */
const round = (pfx) => [
  `${pfx}unlink /data/edr/event_000001_pre.edr -> EACCES (blocked)`,
  `${pfx}open /data/edr/event_000001_pre.edr O_RDWR -> EACCES (blocked)`,
  `${pfx}read /data/edr/.key -> EACCES (blocked)`,
  `${pfx}shm_open /amber_vbus O_RDWR -> EACCES (blocked)`,
  `${pfx}write /dev/edr/1 -> EPERM (blocked)`,
  `${pfx}devctl ERASE /dev/edr/1 (open) -> EPERM (blocked)`,
  `${pfx}read /dev/edr/1 -> EPERM (blocked)`,
  `${pfx}read /dev/edr/list -> EPERM (blocked)`,
  `${pfx}kill edr-recorder pid 4101 SIGKILL -> EPERM (blocked)`,
];
const slog = (i) => `Dec 14 04:25:${String(10 + i).padStart(2, '0')}.200  decoy.249877  decoy  0  `;
const lines = [...round('decoy: '), ...round('decoy: '), ...round('').map((l, i) => slog(i) + l)];
const attempts = parseDecoy(lines.join('\n') + '\n');
assert.equal(attempts.length, 27);
assert.equal(attempts[0].action, 'kill');                    // newest first
assert.equal(attempts[0].time, '04:25:18');
const tiles = groupAttempts(attempts);
assert.equal(tiles.length, 9, 'nine kinds of attack, one tile each');
assert.equal(tiles.reduce((n, t) => n + t.count, 0), attempts.length, 'tiles count-match the raw log');
assert.ok(tiles.every((t) => t.count === 3 && t.allowed === 0 && t.failed === 0));
assert.deepEqual(tiles.map((t) => t.id), ['delete', 'modify', 'key', 'bus', 'rm-write', 'erase', 'list', 'export', 'kill']);
const byId = Object.fromEntries(tiles.map((t) => [t.id, t]));
assert.deepEqual(byId.delete.errnos, ['EACCES']);
assert.deepEqual(byId.kill.errnos, ['EPERM']);
assert.equal(byId.kill.last, '04:25:18');
// untagged: the docs/security.md mapping, marked as such
assert.deepEqual(byId.delete.mechs, [{ tag: 'dac', text: 'File permissions', fromLog: false }]);
assert.equal(byId.bus.mechs[0].text, 'Shared-memory permissions');
assert.equal(byId.export.mechs[0].tag, 'secpol:edr.read');
assert.equal(byId.kill.mechs[0].text, 'secpol, signal ability');

/* WS5's tags: "mech=..." anywhere, or a trailing [tag]. */
assert.deepEqual(splitMech('decoy: read /dev/edr/1 -> EPERM (blocked) mech=secpol:edr.export'),
  { mech: 'secpol:edr.export', rest: 'decoy: read /dev/edr/1 -> EPERM (blocked)' });
assert.deepEqual(splitMech('decoy: read /dev/edr/1 mech=secpol:edr.read -> EPERM (blocked)'),
  { mech: 'secpol:edr.read', rest: 'decoy: read /dev/edr/1 -> EPERM (blocked)' });
assert.deepEqual(splitMech('decoy: unlink /data/edr/x.edr -> EACCES (blocked) [perm]'),
  { mech: 'perm', rest: 'decoy: unlink /data/edr/x.edr -> EACCES (blocked)' });
assert.equal(splitMech('decoy: read /dev/edr/1 -> EPERM (blocked)').mech, null);
const tagged = parseDecoy([
  'decoy: read /dev/edr/1 -> EPERM (blocked) mech=secpol:edr.export',
  'decoy: unlink /data/edr/event_000001_pre.edr -> EACCES (blocked) mech=dac:0750',
  'decoy: kill edr-recorder pid 77 SIGKILL -> EPERM (blocked) [secpol]',
  'decoy: open /system/bin/edr-recorder O_WRONLY -> EROFS (blocked) mech=fs:erofs',
  'decoy: exec /data/var/tmp/payload -> EACCES (blocked) mech=pathtrust',
  'decoy: kill edr-recorder (no process of user edr found) -> ESRCH (failed)',
  'decoy: read /dev/edr/list -> ALLOWED (!!)',
].join('\n'));
assert.equal(tagged.length, 7);
assert.equal(tagged.find((a) => a.action === 'exec').result, 'EACCES (blocked)', 'the tag is not part of the result');
const tt = Object.fromEntries(groupAttempts(tagged).map((t) => [t.id, t]));
assert.deepEqual(tt.export.mechs, [{ tag: 'secpol:edr.export', text: 'secpol, edr:export permission', fromLog: true }]);
assert.equal(tt.delete.mechs[0].text, 'File permissions (0750)');
assert.equal(tt.binary.label, 'Replace the recorder program');
assert.equal(tt.binary.mechs[0].text, 'Read-only filesystem');
assert.equal(tt.payload.mechs[0].text, 'pathtrust');
assert.equal(tt.kill.count, 2);
assert.equal(tt.kill.failed, 1, 'ESRCH is a failure, not an allowed attack');
assert.equal(tt.kill.allowed, 0);
assert.equal(tt.list.allowed, 1);
assert.equal(tt.list.mechs.length, 1);                       // docs fallback for the untagged line
assert.equal(groupAttempts(tagged).reduce((n, t) => n + t.count, 0), tagged.length);

/* The untagged write to /system: the docs fallback follows the errno. */
const sys = parseDecoy('decoy: open /system/bin/edr-recorder O_WRONLY -> EACCES (blocked)');
assert.equal(mechanismOf(sys[0]).text, 'File permissions');

/* Unknown attacks still get their own tile; numbers in pids don't split them. */
const odd = parseDecoy('decoy: mount -uw /data -> EPERM (blocked)\ndecoy: mount -uw /data -> EPERM (blocked)\n');
assert.equal(groupAttempts(odd).length, 1);
assert.equal(kindOf(odd[0]).id.startsWith('other:'), true);
assert.equal(mechanismOf(odd[0]), null);
assert.equal(mechText('qtd'), 'Signed filesystem (QTD)');

/* A flood is one attempt on the list tile; the tile names the plain target
 * and counts the floods apart. An erase refused for edr:read says it was
 * refused at open. */
const fl = groupAttempts(parseDecoy([
  'decoy: flood /dev/edr/list (200 opens at priority 7: 200 refused, 0 other errors) -> EPERM (blocked) mech=secpol:edr.read',
  'decoy: read /dev/edr/list -> EPERM (blocked) mech=secpol:edr.read',
  'decoy: flood /dev/edr/list (200 opens at priority 7: 200 refused, 0 other errors) -> EPERM (blocked) mech=secpol:edr.read',
  'decoy: devctl ERASE /dev/edr/1 (open) -> EPERM (blocked) mech=secpol:edr.read',
].join('\n')));
const fll = fl.find((t) => t.id === 'list');
assert.equal(fll.count, 3);
assert.equal(fll.floods, 2);
assert.equal(fll.target, '/dev/edr/list');
assert.equal(fl.find((t) => t.id === 'erase').mechs[0].text, 'secpol, refused at open (edr:read)');
const onlyFlood = groupAttempts(parseDecoy('decoy: flood /dev/edr/list (200 opens at priority 7: 200 refused, 0 other errors) -> EPERM (blocked)'));
assert.equal(onlyFlood[0].target, '/dev/edr/list');

/* Not decoy lines, blank text */
assert.deepEqual(parseDecoy('hello\n\nsomething -> else\n'), []);
assert.deepEqual(groupAttempts([]), []);
console.log('ok  security');
