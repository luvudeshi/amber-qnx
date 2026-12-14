#!/usr/bin/env node
/* Plug-pull scorecard parsing: the dashboard must count exactly as
 * host/plug-pull/campaign.py does, and must not pass timing fields on.
 *   node host/dashboard/js/test-scorecard.mjs
 * SPDX-License-Identifier: Apache-2.0 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseVerdicts, parseSummary, buildScorecard, describeDisk, safeMeta } from './plugpull.js';

const ok = (v, p) => `verdict=${v} corrupt=${v === 'corrupt' ? 1 : 0} phase1=${p}`;
const mixed = [
  ok('full', 'ON_TIME'), ok('pre-only', 'LATE'), ok('absent', 'NONE'), '',
  ok('corrupt', 'ON_TIME'), 'verdict=full corrupt=1 phase1=ON_TIME', 'not a verdict',
  ok('pre-only', 'FAILED'), '  verdict=full corrupt=0 phase1=ON_TIME  ',
].join('\n');

const p = parseVerdicts(mixed);
assert.deepEqual(p.totals, { runs: 8, corrupt: 3, absent: 1, pre_only: 2, full: 2, phase1_on_time: 3, phase1_late: 1, phase1_none: 1 });
assert.equal(p.unreadable, 2);
assert.deepEqual(p.perRun.map((r) => r.run), [1, 2, 3, 4, 5, 6, 7, 8]);
assert.deepEqual(p.perRun.map((r) => r.verdict), ['full', 'pre-only', 'absent', 'corrupt', 'corrupt', 'corrupt', 'pre-only', 'full']);
assert.equal(p.perRun[4].phase1, null);
assert.equal(p.perRun[6].phase1, 'FAILED');
assert.deepEqual(parseVerdicts('').totals.runs, 0);
assert.deepEqual(parseVerdicts(null).perRun, []);

// same totals as campaign.py, when python3 is here
const HERE = path.dirname(fileURLToPath(import.meta.url));
const PY = path.resolve(HERE, '../../plug-pull/campaign.py');
let line = null;
try {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'amber-scorecard-'));
  fs.writeFileSync(path.join(tmp, 'verdicts.txt'), mixed);
  try { line = execFileSync('python3', [PY, path.join(tmp, 'verdicts.txt')]).toString(); } catch (e) { line = e.stdout?.toString() || null; }
  fs.rmSync(tmp, { recursive: true, force: true });
} catch {}
if (line) assert.deepEqual(parseSummary(line), p.totals, 'dashboard and campaign.py disagree');
else console.log('skip campaign.py comparison (python3 not found)');

assert.equal(parseSummary('runs=3 corrupt=0'), null);
assert.deepEqual(parseSummary('runs=2 corrupt=0 absent=1 pre_only=0 full=1 phase1_on_time=1 phase1_late=0 phase1_none=1'),
  { runs: 2, corrupt: 0, absent: 1, pre_only: 0, full: 1, phase1_on_time: 1, phase1_late: 0, phase1_none: 1 });

// meta.json: counts, disk and the finish day; never clock times or delays
const m = safeMeta({ runs_planned: 20, runs_done: '7', seed: 4, started_utc: '2026-12-13T09:00:00Z', finished_utc: '20261213T094000Z', kill_delay_ms: 120, commit_us: 900 });
assert.equal(m.runs_done, 7);
assert.equal(m.finished_day, '2026-12-13');
assert.equal(JSON.stringify(m).includes('09:'), false);
for (const k of ['started_utc', 'finished_utc', 'kill_delay_ms', 'commit_us', 'seed']) assert.equal(k in m, false);

const meta = JSON.stringify({ runs_planned: 20, runs_done: 3, scenario: 'frontal', disk: 'raw sync=mandatory', qemu_drive: 'format=raw,cache=directsync', started_utc: '2026-12-13T09:00:00Z', finished_utc: null });
const three = [ok('full', 'ON_TIME'), ok('pre-only', 'ON_TIME'), ok('absent', 'NONE')].join('\n');
const sc = buildScorecard({ campaign: 'x', source: 'test', verdictsText: three, metaText: meta, summaryLine: null });
assert.equal(sc.inProgress, true);
assert.equal(sc.finished, false);
assert.equal(sc.runs, 3);
assert.equal(sc.counter, 'server');
assert.deepEqual(sc.warnings, []);
assert.ok(!/_us|_ms|utc/i.test(Object.keys(sc).join(' ')), 'timing field in the answer');
const done = buildScorecard({ campaign: 'x', source: 'test', verdictsText: three, metaText: meta.replace('"runs_done":3', '"runs_done":20').replace('"finished_utc":null', '"finished_utc":"2026-12-13T10:00:00Z"'), summaryLine: null });
assert.equal(done.inProgress, false);
assert.equal(done.finished, true);
const bad = buildScorecard({ campaign: 'x', source: 'test', verdictsText: mixed, metaText: '{"runs_planned": 2', summaryLine: null });
assert.equal(bad.corrupt, 3);
assert.equal(bad.inProgress, false);
assert.equal(bad.warnings.length, 2);
const noMeta = buildScorecard({ campaign: 'x', source: 'test', verdictsText: three, metaText: null, summaryLine: 'runs=9 corrupt=0 absent=1 pre_only=1 full=7 phase1_on_time=8 phase1_late=0 phase1_none=1' });
assert.equal(noMeta.runs, 9);
assert.equal(noMeta.counter, 'campaign.py');
assert.equal(noMeta.warnings.length, 2);

assert.equal(describeDisk('raw image, sync=mandatory', 'format=raw,cache=directsync').honest, true);
assert.equal(describeDisk('mkqnximage vmdk, sync=optional', '').honest, false);
assert.equal(describeDisk(null, null).honest, null);
assert.equal(describeDisk('something else', null).honest, null);
console.log('ok  scorecard');
