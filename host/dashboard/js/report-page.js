/* report.html: fetch the record and the download facts, render the EDR report,
 * keep the examiner's fields and check the expected key fingerprint.
 * SPDX-License-Identifier: Apache-2.0 */
import { pickRecord } from './records.js';
import { renderReport, fingerprintMatch } from './edr-report.js';

const $ = (id) => document.getElementById(id);
const q = new URLSearchParams(location.search);
const id = q.get('file') || q.get('seq');

function fail(text) {
  $('state').textContent = text;
  $('state').className = 'state bad';
}

async function getJson(url) {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res.json();
}

async function main() {
  if (!id) return fail('No record named. Open this page from a record’s “Download EDR report” button.');
  let verify, info;
  try {
    [verify, info] = await Promise.all([getJson('/api/records'), getJson('/api/edr-info').catch(() => ({}))]);
  } catch (e) {
    return fail(`Can’t reach the dashboard server: ${e.message}.`);
  }
  if (!verify.ok) return fail(`Can’t read the records: ${verify.error || 'no answer'}.`);
  const seq = /^\d+$/.test(id) ? Number(id) : id;
  const rec = pickRecord(verify.records, seq);
  if (!rec) return fail(`Record ${id} isn’t in the store any more.`);
  document.title = `Amber: EDR report, record ${rec.seq}`;
  $('report').innerHTML = renderReport({ verify, record: rec, info });   // every value is escaped by renderReport

  // the examiner's fields survive a reload of the same record
  const key = `amber-report-${rec.file || rec.seq}`;
  let kept = {};
  try { kept = JSON.parse(sessionStorage.getItem(key) || '{}'); } catch {}
  for (const f of ['case-no', 'examiner', 'expected-key']) {
    const el = $(f);
    if (!el) continue;
    if (kept[f]) el.value = kept[f];
    el.addEventListener('input', () => {
      kept[f] = el.value;
      try { sessionStorage.setItem(key, JSON.stringify(kept)); } catch {}
      if (f === 'expected-key') checkKey();
    });
  }
  checkKey();
  $('state').textContent = `Record ${rec.seq}. Fill in the case number and examiner, then print.`;
  $('print').disabled = false;
}

function checkKey() {
  const el = $('expected-key');
  const out = $('key-match');
  if (!el || !out) return;
  const r = fingerprintMatch(el.value, el.dataset.signer);
  out.className = `key-match ${r}`;
  out.textContent = {
    empty: 'Type the fingerprint you expect, from a source you trust',
    invalid: 'A fingerprint is 64 hex digits',
    match: 'Matches the key that signed this record',
    mismatch: 'Does not match the key that signed this record',
  }[r];
}

$('print').addEventListener('click', () => window.print());
main();
