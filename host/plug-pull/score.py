#!/usr/bin/env python3
"""Classify one EDR directory after a power cut.

Usage: python3 host/plug-pull/score.py <record-dir>

Prints one line:
  verdict=<absent|pre-only|full|corrupt> corrupt=<0|1> phase1=<ON_TIME|LATE|NONE|FAILED>

Exits 0 for absent, pre-only, or full, and 1 for corrupt.
A late phase-1 commit stays pre-only or full; phase1=LATE so a campaign
can count the deadline. Only a torn or inconsistent directory is corrupt.
"""

import re
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
HEADER = REPO_ROOT / "src" / "common" / "edr_record.h"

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


def main(argv):
    if len(argv) != 1:
        print("usage: score.py <record-dir>", file=sys.stderr)
        return 2
    directory = Path(argv[0])
    if not directory.is_dir():
        print(f"score.py: not a directory: {directory}", file=sys.stderr)
        return 2
    try:
        verdict, corrupt, phase1 = classify(directory)
    except (OSError, ScoreError) as err:
        print(f"score.py: {err}", file=sys.stderr)
        return 2
    print(f"verdict={verdict} corrupt={corrupt} phase1={phase1}")
    return 1 if verdict == "corrupt" else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
