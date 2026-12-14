#!/usr/bin/env python3
"""Amber - turn run_rows.py output into the published CSV (counts only) and
print the totals. usage: summarize.py out.csv a.jsonl [b.jsonl ...]
SPDX-License-Identifier: Apache-2.0"""
import csv, json, sys

COLS = ["run", "row", "scenario", "host_slept", "event_recorded",
        "phase1_on_time", "phase1_late", "commit_failed", "samples_overrun",
        "ticks_total", "ticks_late", "ticks_missed",
        "sim_ticks_total", "sim_ticks_late", "sim_ticks_missed"]

out = sys.argv[1]
rows = []
for path in sys.argv[2:]:
    n = 0
    for line in open(path):
        r = json.loads(line)
        if "valid" not in r:
            continue
        n += 1
        rows.append({
            "run": r["label"], "row": n, "scenario": r["scenario"],
            "host_slept": "yes" if not r["valid"] else "no",
            "event_recorded": r["event"], "phase1_on_time": r["phase1_on_time"],
            "phase1_late": r["phase1_late"], "commit_failed": r["failed"],
            "samples_overrun": r["samples_overrun"], "ticks_total": r["ticks_total"],
            "ticks_late": r["ticks_late"], "ticks_missed": r["ticks_missed"],
            "sim_ticks_total": r["sim_ticks_total"], "sim_ticks_late": r["sim_ticks_late"],
            "sim_ticks_missed": r["sim_ticks_missed"]})
with open(out, "w", newline="") as f:
    w = csv.DictWriter(f, COLS)
    w.writeheader()
    w.writerows(rows)

for run in sorted({r["run"] for r in rows}):
    rs = [r for r in rows if r["run"] == run]
    for name, sel in (("all rows", rs),
                      ("host awake", [r for r in rs if r["host_slept"] == "no"])):
        tot = {k: sum(r[k] for r in sel) for k in COLS[4:]}
        print(f"{run} {name}: rows={len(sel)} " + " ".join(f"{k}={v}" for k, v in tot.items()))
