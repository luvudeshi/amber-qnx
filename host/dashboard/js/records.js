/* One event can seal two files. The shelf keeps both; a sequence number
 * picks the phase-2 file when it exists.
 * SPDX-License-Identifier: Apache-2.0 */

export function recordKey(r) {
  return r.file || `${r.seq}:${r.phase || ''}`;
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
