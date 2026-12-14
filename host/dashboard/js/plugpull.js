/* Plug-pull scorecard: pure parsing shared by server.mjs (Node) and the page.
 * No DOM, no timing fields: only counts, outcomes and deadline verdicts.
 * SPDX-License-Identifier: Apache-2.0 */

/* One line per run, as host/plug-pull/score.py prints it. */
const LINE = /^verdict=(absent|pre-only|full|corrupt)\s+corrupt=([01])\s+phase1=(ON_TIME|LATE|NONE|FAILED)\s*$/;

/**
 * Parse verdicts.txt the same way host/plug-pull/campaign.py does: a blank
 * line is skipped, a line that does not match (or whose corrupt flag disagrees
 * with its verdict) counts as corrupt, and only a matching line counts toward
 * the phase-1 tallies.
 * Returns { totals, perRun, unreadable }.
 */
export function parseVerdicts(text) {
  const totals = { runs: 0, corrupt: 0, absent: 0, pre_only: 0, full: 0, phase1_on_time: 0, phase1_late: 0, phase1_none: 0 };
  const perRun = [];
  let unreadable = 0;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    totals.runs += 1;
    const run = totals.runs;
    const m = line.match(LINE);
    if (!m) { totals.corrupt += 1; unreadable += 1; perRun.push({ run, verdict: 'corrupt', phase1: null, unreadable: true }); continue; }
    const [, verdict, flag, phase1] = m;
    if ((flag === '1') !== (verdict === 'corrupt')) {
      totals.corrupt += 1; unreadable += 1;
      perRun.push({ run, verdict: 'corrupt', phase1: null, unreadable: true });
      continue;
    }
    if (verdict === 'absent') totals.absent += 1;
    else if (verdict === 'pre-only') totals.pre_only += 1;
    else if (verdict === 'full') totals.full += 1;
    else totals.corrupt += 1;
    if (phase1 === 'ON_TIME') totals.phase1_on_time += 1;
    else if (phase1 === 'LATE') totals.phase1_late += 1;
    else if (phase1 === 'NONE') totals.phase1_none += 1;
    perRun.push({ run, verdict, phase1 });
  }
  return { totals, perRun, unreadable };
}

const SUMMARY_KEYS = ['runs', 'corrupt', 'absent', 'pre_only', 'full', 'phase1_on_time', 'phase1_late', 'phase1_none'];

/** Parse campaign.py's one-line scorecard. Returns null unless every key is present. */
export function parseSummary(text) {
  const out = {};
  for (const m of String(text || '').matchAll(/\b([a-z0-9_]+)=(\d+)\b/g)) out[m[1]] = Number(m[2]);
  return SUMMARY_KEYS.every((k) => Number.isInteger(out[k])) ? Object.fromEntries(SUMMARY_KEYS.map((k) => [k, out[k]])) : null;
}

/** meta.json without anything that measures time: only what the page shows. The seed is
 * left out too: with the per-run verdicts it would give back each run's kill delay. */
export function safeMeta(meta) {
  const m = meta && typeof meta === 'object' && !Array.isArray(meta) ? meta : {};
  const int = (v) => (Number.isInteger(Number(v)) && v !== '' && v != null && Number(v) >= 0 ? Number(v) : null);
  const str = (v, n = 200) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);
  // the finish day only: start and finish clock times together would give a duration
  const day = (v) => { const s = str(v, 40); const d = s && s.match(/^(\d{4})-?(\d{2})-?(\d{2})/); return d ? `${d[1]}-${d[2]}-${d[3]}` : null; };
  return {
    runs_planned: int(m.runs_planned), runs_done: int(m.runs_done),
    scenario: str(m.scenario, 40), disk: str(m.disk), qemu_drive: str(m.qemu_drive),
    git_commit: str(m.git_commit, 40), finished_day: day(m.finished_utc),
  };
}

/**
 * Whole scorecard from the campaign's file texts (null when a file is missing).
 * summaryLine: campaign.py's output, used for the totals when it parses.
 */
export function buildScorecard({ campaign, source, where = null, verdictsText, metaText, summaryLine }) {
  const warnings = [];
  const { totals: mine, perRun, unreadable } = parseVerdicts(verdictsText);
  let totals = mine, counter = 'server';
  const theirs = parseSummary(summaryLine);
  if (theirs) {
    totals = theirs; counter = 'campaign.py';
    if (SUMMARY_KEYS.some((k) => theirs[k] !== mine[k])) warnings.push('campaign.py and the dashboard count these runs differently. The totals are campaign.py’s.');
  }
  if (unreadable) warnings.push(`${unreadable} ${unreadable === 1 ? 'line' : 'lines'} in verdicts.txt couldn’t be read, so ${unreadable === 1 ? 'it counts' : 'they count'} as corrupt.`);
  let meta = safeMeta(null), metaOk = false;
  if (metaText == null) warnings.push('meta.json is missing, so the disk and the planned number of runs are unknown.');
  else {
    try { meta = safeMeta(JSON.parse(metaText)); metaOk = true; } catch { warnings.push('meta.json couldn’t be read, so the disk and the planned number of runs are unknown.'); }
  }
  const planned = meta.runs_planned;
  const done = meta.runs_done != null ? Math.max(meta.runs_done, totals.runs) : totals.runs;
  const inProgress = metaOk && planned != null && done < planned && !meta.finished_day;
  const phase1Failed = perRun.filter((r) => r.phase1 === 'FAILED').length;
  return {
    ok: true, available: true, campaign, source, where, counter,
    ...totals, phase1_failed: phase1Failed,
    runs_planned: planned, runs_done: done,
    disk: meta.disk, qemu_drive: meta.qemu_drive, scenario: meta.scenario, git_commit: meta.git_commit,
    finished: !!meta.finished_day && !inProgress, finished_day: meta.finished_day,
    inProgress, perRun: perRun.map(({ run, verdict, phase1 }) => ({ run, verdict, phase1 })), warnings,
  };
}

/* ---------------- words for the page ---------------- */
export const OUTCOME = {
  full: { word: 'Complete record', why: 'Both files sealed and verified.' },
  'pre-only': { word: 'Phase 1 only', why: 'The power went before phase 2. The pre-crash record is intact.' },
  absent: { word: 'Cleanly absent', why: 'The power went before phase 1 sealed. Nothing half-written was left behind.' },
  corrupt: { word: 'Corrupt', why: 'A torn or unverifiable file was left on disk.' },
};
export const PHASE1 = {
  ON_TIME: 'Phase 1 sealed on time',
  LATE: 'Phase 1 sealed late',
  NONE: 'Phase 1 verdict not logged',
  FAILED: 'Phase 1 seal failed',
};

/**
 * The disk the campaign ran on, in plain words.
 * honest: true for the raw sync=mandatory disk, false for the boot image's
 * vmdk (or a disk described as sync=optional), null when the description doesn't say.
 */
export function describeDisk(disk, drive) {
  const d = `${disk || ''} ${drive || ''}`.toLowerCase();
  if (!d.trim()) return { text: 'The disk it ran on wasn’t recorded.', honest: null };
  const raw = /\braw\b|format=raw/.test(d);
  const mandatory = /sync=mandatory|\bmandatory\b/.test(d);
  const optional = /sync=optional|\boptional\b|vmdk/.test(d);
  if (raw && mandatory && !optional) {
    const through = /directsync/.test(d) ? ', with every write passed straight through to the host file' : '';
    return { text: `A separate raw disk image, mounted sync=mandatory${through}.`, honest: true };
  }
  if (optional) return { text: 'The boot image’s own vmdk disk, not the raw evidence disk. A pass on it doesn’t prove the file system survives a power cut; that needs the raw disk mounted sync=mandatory.', honest: false };
  return { text: `Disk: ${disk || drive}.`, honest: null };
}
