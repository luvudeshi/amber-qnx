#!/usr/bin/env bash
# Dry-run checks for host/qemu/plug-pull.sh.
# Uses --dry-run, so the harness must not signal --pid. Does not require
# host/plug-pull/score.py and does not produce a plug-pull score.
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
HARNESS="$ROOT/host/qemu/plug-pull.sh"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

# Preamble, then the recorder's trigger line. The line is already in the
# file, so the harness must not block on --timeout.
serial="$tmp/serial.log"
cat >"$serial" <<'EOF'
preamble: qemu serial console
ifs start
CRASH_START seq=1
EOF

start=$SECONDS
status=0
bash "$HARNESS" --dry-run --seed 1 --serial "$serial" --pid 999999 --timeout 2 \
  >"$tmp/out1" 2>"$tmp/err1" || status=$?
elapsed=$((SECONDS - start))

if [[ "$status" -ne 0 ]]; then
  echo "stdout:" >&2
  cat "$tmp/out1" >&2
  echo "stderr:" >&2
  cat "$tmp/err1" >&2
  fail "dry-run exited $status (expected 0; a kill must not fail the run)"
fi

if [[ "$elapsed" -ge 2 ]]; then
  fail "dry-run hit the timeout even though CRASH_START was already in the log"
fi

if [[ -s "$tmp/err1" ]]; then
  cat "$tmp/err1" >&2
  fail "dry-run wrote to stderr"
fi

line="$(grep -E '^delay_ms=[0-9]+ action=dry-run$' "$tmp/out1" || true)"
if [[ -z "$line" ]]; then
  cat "$tmp/out1" >&2
  fail "dry-run did not print delay_ms=<n> action=dry-run"
fi

out_lines="$(grep -c . "$tmp/out1" || true)"
if [[ "$out_lines" -ne 1 ]]; then
  cat "$tmp/out1" >&2
  fail "expected one stdout line, got $out_lines"
fi

if grep -q 'action=killed' "$tmp/out1"; then
  fail "dry-run printed action=killed"
fi

delay="${line#delay_ms=}"
delay="${delay%% *}"
if [[ "$delay" -lt 0 || "$delay" -gt 400 ]]; then
  fail "delay_ms=$delay is outside 0..400"
fi

expect="$(awk -v seed=1 'BEGIN { srand(seed); print int(rand() * 401) }')"
if [[ "$delay" != "$expect" ]]; then
  fail "delay_ms=$delay, awk srand(1) produced $expect"
fi

# No CRASH_START: one stderr line and exit 2. Still --dry-run, so no signal.
cat >"$tmp/noserial.log" <<'EOF'
preamble only
no crash marker here
EOF

status=0
bash "$HARNESS" --dry-run --seed 1 --serial "$tmp/noserial.log" --pid 999999 --timeout 2 \
  >"$tmp/out2" 2>"$tmp/err2" || status=$?

if [[ "$status" -ne 2 ]]; then
  echo "stdout:" >&2
  cat "$tmp/out2" >&2
  echo "stderr:" >&2
  cat "$tmp/err2" >&2
  fail "missing CRASH_START exited $status (expected 2)"
fi

err_lines="$(grep -c . "$tmp/err2" || true)"
if [[ "$err_lines" -ne 1 ]]; then
  cat "$tmp/err2" >&2
  fail "expected one stderr line, got $err_lines"
fi

if ! grep -q 'CRASH_START' "$tmp/err2"; then
  cat "$tmp/err2" >&2
  fail "stderr did not mention CRASH_START"
fi

if [[ -s "$tmp/out2" ]]; then
  cat "$tmp/out2" >&2
  fail "missing CRASH_START still wrote to stdout"
fi

echo "ok: delay_ms=${delay} action=dry-run; missing CRASH_START exits 2"
