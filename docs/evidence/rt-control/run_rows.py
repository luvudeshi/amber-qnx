#!/usr/bin/env python3
"""Amber - real-time control runs (docs/evidence/rt-control/README.md).

Runs crash scenarios on the QEMU target and records, per scenario, how the
recorder's counters moved. During each scenario a second decoy burns 100% of
CPU 0 at RR 10 (on top of the boot-time decoy's 50% burner, also on CPU 0);
it is stopped 12 s after the scenario starts, and the counters are read 3 s
later, so a recorder that was starved has caught up.

A scenario during which the host slept (the wall clock moved but the
monotonic clock did not) is marked host_slept and repeated: a sleeping host
freezes the whole VM, and on wake every tick of the sleep is overdue.

usage: run_rows.py <label> <rows wanted> <max attempts> <out.jsonl>
The jsonl keeps local details; publish only the CSV made by summarize.py.
SPDX-License-Identifier: Apache-2.0
"""
import json, socket, subprocess, sys, time

import os
REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
label, need, maxatt, out = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), sys.argv[4]
HOG = ("on -u 63:63 -p 10r -C 0 -T infot_t /system/bin/decoy-infotainment -b 100 -C 0 "
       "-i 5 -n 100000 </dev/null >/tmp/rt-hog.log 2>&1 & echo $!")


def ssh(cmd):
    try:
        return subprocess.run([f"{REPO}/host/qemu/target.sh", "ssh", cmd], capture_output=True,
                              text=True, timeout=60).stdout.strip()
    except subprocess.TimeoutExpired:
        return ""


def drift():
    return time.time() - time.monotonic()


class Tel:
    def __init__(self):
        self.s = socket.create_connection(("127.0.0.1", 5555), timeout=10)
        self.f = self.s.makefile("r")

    def read(self):
        while True:
            line = self.f.readline()
            if not line:
                raise SystemExit("telemetry closed")
            try:
                return json.loads(line)
            except ValueError:
                pass

    def latest(self, dur=0.3):
        end = time.time() + dur
        t = self.read()
        while time.time() < end:
            t = self.read()
        return t

    def send(self, msg):
        self.s.sendall(msg.encode())


def rec(t):
    r = t["rec"]
    d = {k: r[k] for k in ("events", "on_time", "late", "failed", "overrun",
                           "ticks_total", "ticks_late", "ticks_missed", "hb", "state")}
    for k in ("ticks_total", "ticks_late", "ticks_missed"):
        d["sim_" + k] = t["sim"][k]
    return d


scns = ["frontal", "rear-end"]
valid = att = 0
with open(out, "a") as fo:
    while valid < need and att < maxatt:
        att += 1
        name = scns[valid % 2]
        pid = ""
        try:
            tel = Tel()
            tel.send("scenario idle\n")
            d0 = drift()
            pid = ssh(HOG)
            tel.latest(1.0)                     # settle with the burner on
            before = rec(tel.latest(0.2))
            tel.send(f"scenario {name}\n")
            tel.latest(12.0)                    # impact at 6.7/7.5 s, phase 2, hold-off
            ssh(f"kill {pid}") if pid.isdigit() else None
            pid_killed = pid
            tel.latest(3.0)                     # let a starved recorder catch up
            after = rec(tel.latest(0.2))
            d1 = drift()
        except (OSError, SystemExit) as e:
            print(json.dumps({"label": label, "attempt": att, "error": str(e)}), flush=True)
            if pid.isdigit():
                ssh(f"kill {pid}")
            time.sleep(5)
            continue
        ok = abs(d1 - d0) < 0.5 and pid.isdigit()
        row = {"label": label, "attempt": att, "valid": ok, "scenario": name,
               "host_sleep_s": round(d1 - d0, 1),
               "event": after["events"] - before["events"],
               "phase1_on_time": after["on_time"] - before["on_time"],
               "phase1_late": after["late"] - before["late"],
               "failed": after["failed"] - before["failed"],
               "samples_overrun": after["overrun"] - before["overrun"],
               "ticks_total": after["ticks_total"] - before["ticks_total"],
               "ticks_late": after["ticks_late"] - before["ticks_late"],
               "ticks_missed": after["ticks_missed"] - before["ticks_missed"],
               "sim_ticks_total": after["sim_ticks_total"] - before["sim_ticks_total"],
               "sim_ticks_late": after["sim_ticks_late"] - before["sim_ticks_late"],
               "sim_ticks_missed": after["sim_ticks_missed"] - before["sim_ticks_missed"]}
        fo.write(json.dumps(row) + "\n")
        fo.flush()
        print(json.dumps(row), flush=True)
        if ok:
            valid += 1
        try:
            tel.send("scenario idle\n")
            tel.s.close()
        except OSError:
            pass
        time.sleep(1.0)
print(f"done: {valid} valid of {att} attempts", flush=True)
