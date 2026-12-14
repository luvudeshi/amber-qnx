#!/usr/bin/env python3
"""Classify one EDR directory after a power cut.

Usage: python3 host/plug-pull/score.py [--no-verify] <record-dir>

Prints one line:
  verdict=<absent|pre-only|full|corrupt> corrupt=<0|1> phase1=<ON_TIME|LATE|NONE|FAILED>

Exits 0 for absent, pre-only, or full, and 1 for corrupt.
A late phase-1 commit stays pre-only or full; phase1=LATE so a campaign
can count the deadline. A torn file, a gap, or a file edr-verify rejects
is corrupt.

By default the structural check is followed by `build/host/edr-verify -j`
(or $AMBER_EDR_VERIFY). A right-sized file that does not verify is corrupt.
`--no-verify` skips that and reports shape only.
"""

import json
import os
import re
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
HEADER = REPO_ROOT / "src" / "common" / "edr_record.h"
VERIFY_BIN = REPO_ROOT / "build" / "host" / "edr-verify"
OUTCOMES = ("absent", "pre-only", "full", "corrupt")

EVENT_NAME = re.compile(r"^event_(\d+)_(pre|full)\.(edr|tmp)$")
LOG_LINE = re.compile(
    r"^seq=(\d+)\s+phase=(pre|full)\s+commit_us=\d+\s+"
    r"deadline_ms=\d+\s+result=(\S+)\s*$"
)
PHASE1_RESULTS = ("ON_TIME", "LATE", "FAILED")


class ScoreError(Exception):
    pass


def edr_record_size():
    """Parse EDR_RECORD_SIZE from src/common/edr_record.h."""
    try:
        text = HEADER.read_text(encoding="utf-8")
    except OSError as err:
        raise ScoreError(f"cannot read {HEADER}: {err}") from err
    match = re.search(
        r"(?m)^[ \t]*#define[ \t]+EDR_RECORD_SIZE[ \t]+(\d+)u?\b",
        text,
    )
    if not match:
        raise ScoreError(f"EDR_RECORD_SIZE not defined in {HEADER}")
    return int(match.group(1))


def scan_events(directory):
    """Map each event sequence to its pre and full record paths.

    event_N_*.tmp is an interrupted commit. It occupies a sequence number
    but is not a record: if the matching .edr is absent, that attempt is absent.
    """
    events = {}
    for entry in directory.iterdir():
        if not entry.is_file():
            continue
        match = EVENT_NAME.match(entry.name)
        if not match:
            continue
        seq = int(match.group(1))
        kind = match.group(2)
        ext = match.group(3)
        info = events.setdefault(seq, {"pre": None, "full": None})
        if ext == "edr":
            info[kind] = entry
    return events


def phase1_result(directory, seq):
    """Phase-1 deadline for seq from commit.log.

    The last phase=pre line for that sequence wins. A missing log or a
    missing pre line is NONE. ON_TIME, LATE, and FAILED pass through.
    """
    log_path = directory / "commit.log"
    if not log_path.is_file():
        return "NONE"
    found = "NONE"
    text = log_path.read_text(encoding="utf-8", errors="replace")
    for raw in text.splitlines():
        match = LOG_LINE.match(raw.strip())
        if not match:
            continue
        if int(match.group(1)) != seq or match.group(2) != "pre":
            continue
        result = match.group(3)
        found = result if result in PHASE1_RESULTS else "NONE"
    return found


def _has_gap(seqs):
    """True when sequence numbers are not exactly 1, 2, ..., N."""
    ordered = sorted(seqs)
    if ordered[0] != 1:
        return True
    return any(nxt != prev + 1 for prev, nxt in zip(ordered, ordered[1:]))


def classify(directory):
    """Return (verdict, corrupt_flag, phase1) for one record directory."""
    size = edr_record_size()
    events = scan_events(directory)
    if not events:
        return "absent", 0, "NONE"

    highest = max(events)
    corrupt = _has_gap(events)
    for info in events.values():
        if info["full"] is not None and info["pre"] is None:
            corrupt = True
        for path in (info["pre"], info["full"]):
            if path is not None and path.stat().st_size != size:
                corrupt = True

    phase1 = phase1_result(directory, highest)
    if corrupt:
        return "corrupt", 1, phase1

    info = events[highest]
    if info["pre"] is not None and info["full"] is not None:
        return "full", 0, phase1
    if info["pre"] is not None:
        return "pre-only", 0, phase1
    return "absent", 0, phase1


def verify_outcome(directory):
    """Ask edr-verify for absent, pre-only, full, or corrupt.

    A non-zero exit is a corrupt store; the JSON outcome is still read.
    """
    binary = os.environ.get("AMBER_EDR_VERIFY") or str(VERIFY_BIN)
    if not Path(binary).is_file():
        raise ScoreError(f"edr-verify not built: {binary} (make HOST=1)")
    proc = subprocess.run(
        [binary, "-d", str(directory), "-j"],
        capture_output=True,
        text=True,
        check=False,
    )
    try:
        data = json.loads(proc.stdout)
    except json.JSONDecodeError as err:
        detail = proc.stderr.strip() or str(err)
        raise ScoreError(f"edr-verify did not print JSON: {detail}") from err
    outcome = data.get("outcome")
    if outcome not in OUTCOMES:
        raise ScoreError(f"edr-verify outcome {outcome!r}")
    return outcome


def apply_verify(directory, verdict, phase1):
    """Structural corrupt stays corrupt. Otherwise edr-verify decides."""
    outcome = verify_outcome(directory)
    if verdict == "corrupt" or outcome == "corrupt":
        return "corrupt", 1, phase1
    if outcome == "absent":
        return "absent", 0, "NONE"
    return outcome, 0, phase1


def main(argv):
    verify = True
    args = []
    for arg in argv:
        if arg == "--no-verify":
            verify = False
        else:
            args.append(arg)
    if len(args) != 1:
        print("usage: score.py [--no-verify] <record-dir>", file=sys.stderr)
        return 2
    directory = Path(args[0])
    if not directory.is_dir():
        print(f"score.py: not a directory: {directory}", file=sys.stderr)
        return 2
    try:
        verdict, corrupt, phase1 = classify(directory)
        if verify:
            verdict, corrupt, phase1 = apply_verify(directory, verdict, phase1)
    except (OSError, ScoreError) as err:
        print(f"score.py: {err}", file=sys.stderr)
        return 2
    print(f"verdict={verdict} corrupt={corrupt} phase1={phase1}")
    return 1 if verdict == "corrupt" else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
