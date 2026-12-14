#!/usr/bin/env bash
# Amber plug-pull harness.
#
# A score from the disk host/qemu/run.sh boots does not prove fs-qnx6. That
# guest disk is the mkqnximage vmdk (output/disk-qemu.vmdk, cache=directsync),
# and the image mounts /data sync=optional. The honest disk is a second raw
# image mounted sync=mandatory (format=raw,cache=directsync; aio=threads on
# macOS). That raw disk is not in this tree. This harness, plus its dry-run
# test, is not a claim that a plug-pull was performed. A 20-run proof still
# needs the raw sync=mandatory disk.
#
# run.sh starts QEMU headless, writes the serial console to
# <vm-dir>/output/console.log (-serial file:output/console.log; --fg uses
# -serial mon:stdio), and records the pid in output/qemu.pid (-pidfile).
# Point --serial at that log and --pid at that pid. This script never uses SSH.
#
# Usage:
#   host/qemu/plug-pull.sh --serial LOG --pid PID [--records DIR]
#                          [--dry-run] [--seed N] [--timeout SECONDS]
#
# Follow the serial log until the first line matching CRASH_START (the
# recorder prints "CRASH_START seq=<number>" before fsync). The line may
# already be present, or the file may grow. Then wait a random integer
# 0..400 ms. With --seed N the delay is deterministic from awk, not $RANDOM:
#   awk -v seed=N 'BEGIN { srand(seed); print int(rand() * 401) }'
# Without --seed, awk srand() seeds from the current time.
#
# --dry-run does not signal the pid. It prints:
#   delay_ms=<n> action=dry-run
# A real run kill -9s the pid and prints:
#   delay_ms=<n> action=killed pid=<pid>
# --timeout SECONDS (default 30) bounds the wait. If CRASH_START never
# appears, exit 2 with one line on stderr.
# If --records DIR is set and host/plug-pull/score.py exists, run
# `python3 host/plug-pull/score.py DIR` afterward and pass its status through.
# If score.py is not present yet, skip it and exit 0.
#
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"

usage() {
  echo "usage: $0 --serial LOG --pid PID [--records DIR] [--dry-run] [--seed N] [--timeout SECONDS]" >&2
}

serial=""
pid=""
records=""
dry_run=0
seed=""
timeout=30

while [[ $# -gt 0 ]]; do
  case "$1" in
    --serial)
      [[ $# -ge 2 ]] || { echo "error: --serial requires a value" >&2; exit 1; }
      serial="$2"
      shift 2
      ;;
    --pid)
      [[ $# -ge 2 ]] || { echo "error: --pid requires a value" >&2; exit 1; }
      pid="$2"
      shift 2
      ;;
    --records)
      [[ $# -ge 2 ]] || { echo "error: --records requires a value" >&2; exit 1; }
      records="$2"
      shift 2
      ;;
    --dry-run)
      dry_run=1
      shift
      ;;
    --seed)
      [[ $# -ge 2 ]] || { echo "error: --seed requires a value" >&2; exit 1; }
      seed="$2"
      shift 2
      ;;
    --timeout)
      [[ $# -ge 2 ]] || { echo "error: --timeout requires a value" >&2; exit 1; }
      timeout="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "error: unknown argument: $1" >&2
      usage
      exit 1
      ;;
  esac
done

if [[ -z "$serial" || -z "$pid" ]]; then
  echo "error: --serial and --pid are required" >&2
  usage
  exit 1
fi

if ! [[ "$pid" =~ ^[1-9][0-9]*$ ]]; then
  echo "error: --pid must be a positive integer" >&2
  exit 1
fi

if ! [[ "$timeout" =~ ^[0-9]+$ ]]; then
  echo "error: --timeout must be a non-negative integer number of seconds" >&2
  exit 1
fi

if [[ -n "$seed" ]] && ! [[ "$seed" =~ ^-?[0-9]+$ ]]; then
  echo "error: --seed must be an integer" >&2
  exit 1
fi

# Poll the log so a missing CRASH_START cannot wait forever. Do not use
# tail -f. This wait does not signal any process.
found=0
start=$SECONDS
while true; do
  if [[ -f "$serial" ]] && grep -q -F 'CRASH_START' "$serial" 2>/dev/null; then
    found=1
    break
  fi
  if [[ $((SECONDS - start)) -ge "$timeout" ]]; then
    break
  fi
  sleep 0.05
done

if [[ "$found" -ne 1 ]]; then
  echo "plug-pull: CRASH_START not seen within ${timeout}s: $serial" >&2
  exit 2
fi

# Integer milliseconds in 0..400. Seeded path is awk srand(seed), not $RANDOM.
if [[ -n "$seed" ]]; then
  delay_ms="$(awk -v seed="$seed" 'BEGIN { srand(seed); print int(rand() * 401) }')"
else
  delay_ms="$(awk 'BEGIN { srand(); print int(rand() * 401) }')"
fi

if ! [[ "$delay_ms" =~ ^[0-9]+$ ]] || [[ "$delay_ms" -gt 400 ]]; then
  echo "plug-pull: delay generator returned '${delay_ms}'" >&2
  exit 1
fi

if [[ "$delay_ms" -gt 0 ]]; then
  sleep "$(awk -v ms="$delay_ms" 'BEGIN { printf "%.3f", ms / 1000 }')"
fi

if [[ "$dry_run" -eq 1 ]]; then
  printf 'delay_ms=%s action=dry-run\n' "$delay_ms"
else
  # Real run only. --dry-run took the branch above and must not reach kill.
  kill -9 "$pid"
  printf 'delay_ms=%s action=killed pid=%s\n' "$delay_ms" "$pid"
fi

# score.py is owned by another change. Skip it until that file exists.
score="$ROOT/host/plug-pull/score.py"
if [[ -n "$records" && -f "$score" ]]; then
  python3 "$score" "$records" || exit $?
fi
exit 0
