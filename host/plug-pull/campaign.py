#!/usr/bin/env python3
"""Total one score.py line per plug-pull run.

Usage: python3 host/plug-pull/campaign.py verdicts.txt

Prints:
  runs=N corrupt=C absent=A pre_only=P full=F phase1_on_time=T phase1_late=L phase1_none=M

Exits 1 when corrupt > 0, otherwise 0. A late phase-1 commit is counted,
not failed.
"""

import re
import sys
from pathlib import Path

LINE = re.compile(
    r"^verdict=(absent|pre-only|full|corrupt)\s+"
    r"corrupt=([01])\s+"
    r"phase1=(ON_TIME|LATE|NONE|FAILED)\s*$"
)


def summarize(text):
    runs = corrupt = absent = pre_only = full = 0
    on_time = late = none = 0
    for raw in text.splitlines():
        line = raw.strip()
        if not line:
            continue
        runs += 1
        match = LINE.match(line)
        if not match:
            corrupt += 1
            continue
        verdict = match.group(1)
        flag = match.group(2) == "1"
        if flag != (verdict == "corrupt"):
            corrupt += 1
            continue
        if verdict == "absent":
            absent += 1
        elif verdict == "pre-only":
            pre_only += 1
        elif verdict == "full":
            full += 1
        else:
            corrupt += 1
        phase1 = match.group(3)
        if phase1 == "ON_TIME":
            on_time += 1
        elif phase1 == "LATE":
            late += 1
        elif phase1 == "NONE":
            none += 1
    return runs, corrupt, absent, pre_only, full, on_time, late, none


def format_scorecard(counts):
    runs, corrupt, absent, pre_only, full, on_time, late, none = counts
    return (
        f"runs={runs} corrupt={corrupt} absent={absent} "
        f"pre_only={pre_only} full={full} "
        f"phase1_on_time={on_time} phase1_late={late} phase1_none={none}"
    )


def main(argv):
    if len(argv) != 1:
        print("usage: campaign.py verdicts.txt", file=sys.stderr)
        return 2
    path = Path(argv[0])
    try:
        text = path.read_text(encoding="utf-8")
    except OSError as err:
        print(f"campaign.py: {err}", file=sys.stderr)
        return 2
    counts = summarize(text)
    print(format_scorecard(counts))
    return 1 if counts[1] else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
