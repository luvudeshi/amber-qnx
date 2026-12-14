#!/usr/bin/env bash
# Amber - plug-pull campaign: N power cuts during a real crash, each scored.
#
#   host/qemu/campaign.sh -n N [--seed S] [--scenario frontal|rear_end]
#                         [--vm DIR] [--out DIR] [--provision] [--dry-run]
#
#   -n N          runs to do (required)
#   --seed S      campaign seed (default: taken from the clock, written to
#                 meta.json). Run i passes --seed S+i to plug-pull.sh, so the
#                 same S gives the same kill delays.
#   --scenario    frontal (default) or rear_end
#   --vm DIR      mkqnximage directory (default build/vm)
#   --out DIR     results (default build/plug-pull/<UTC stamp>/)
#   --provision   format a new evidence disk before run 1
#                 (host/qemu/provision-edr-disk.sh --force). This deletes the
#                 records on it. Without it the campaign continues the chain
#                 already on the disk.
#   --dry-run     self-test of the pipeline: plug-pull.sh --dry-run, then wait
#                 for the full record, sync, and stop QEMU. Every run should
#                 score full.
#
# One run:
#   1. Make sure the VM is a fresh boot (no CRASH_START on its console yet)
#      with edr-recorder armed and ssh answering. The boot that follows a cut
#      is reused as the next run's fresh boot.
#   2. Read the newest committed seq on /data/edr over ssh (the pre-run state).
#   3. Start host/qemu/plug-pull.sh in the background (it waits for
#      CRASH_START, waits 0..400 ms, kill -9s QEMU), then start the scenario.
#      The scenario goes straight to vehicle-sim on telemetry port 5555
#      (it serves up to four clients, so a dashboard can stay connected). If
#      that fails (all four slots taken, or an older vehicle-sim that served
#      one client at a time), it goes through the dashboard's
#      POST /api/scenario instead, which forwards it over the same port
#      (AMBER_DASH, default http://127.0.0.1:8563; empty disables).
#   4. Boot again (host/qemu/run.sh). Keep the console of the cut and of the
#      boot, and the boot-time amber-verify lines.
#   5. Copy commit.log, pubkey and event_* from /data/edr into
#      <out>/run-NNN/records/ (never .key or .reserve) and score them with
#      host/plug-pull/score.py, which uses build/host/edr-verify
#      (built here with make HOST=1 if needed).
#
# score.py classifies the newest seq in the directory. The chain continues
# across runs, so when no file of the run's own event survived the cut the
# newest seq belongs to an earlier run. The campaign compares the newest seq
# with the pre-run state: if it did not grow, the run is scored
#   verdict=absent corrupt=0 phase1=NONE
# unless score.py finds the chain corrupt, in which case its line stands.
# score.py's own line is always kept in run-NNN/score.txt.
#
# Boot hangs are retried once, then the run is a harness error: listed in
# harness_errors.txt and runs.csv, never in verdicts.txt. If the evidence disk
# does not mount after a cut (amber-edr-disk: ERROR), the run is corrupt, a
# copy of the disk is kept in run-NNN/, and the campaign stops.
#
# runs.csv also has phase1_console: the phase-1 deadline verdict the recorder
# printed on the serial console before the cut. score.py reads phase1 from
# commit.log on the disk, and a cut can lose commit.log's newest lines.
#
# Output in <out>/: verdicts.txt (one score line per scored run), runs.csv,
# meta.json, summary.txt (host/plug-pull/campaign.py), harness_errors.txt,
# campaign.log, run-NNN/. Exit status: 0 when every run was scored and none
# is corrupt, 1 when a run is corrupt, 2 for usage errors, 3 when a run was a
# harness error or the campaign stopped early.
# Ctrl-C stops QEMU and the harness. A finished campaign leaves the VM
# booted and running Amber.
#
# This file records counts and verdicts only: no commit or filesystem times.
# SPDX-License-Identifier: Apache-2.0
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
T="$ROOT/host/qemu/target.sh"
PLUG="$ROOT/host/qemu/plug-pull.sh"
SCORE="$ROOT/host/plug-pull/score.py"
TOTAL="$ROOT/host/plug-pull/campaign.py"
VERIFY_BIN="$ROOT/build/host/edr-verify"

N=""
SEED=""
SCENARIO=frontal
VM="$ROOT/build/vm"
OUT=""
PROVISION=0
DRY=0
DASH="${AMBER_DASH-http://127.0.0.1:8563}"
TEL="127.0.0.1:${AMBER_TEL_PORT:-5555}"
BOOT_TIMEOUT="${AMBER_BOOT_TIMEOUT:-300}"     # seconds for one boot to arm
CRASH_TIMEOUT=60                              # seconds for CRASH_START
MAX_HARNESS_IN_A_ROW=3

usage() { sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//' >&2; }

while [ $# -gt 0 ]; do
  case "$1" in
    -n)          N="${2:-}"; shift 2 ;;
    --seed)      SEED="${2:-}"; shift 2 ;;
    --scenario)  SCENARIO="${2:-}"; shift 2 ;;
    --vm)        VM="${2:-}"; shift 2 ;;
    --out)       OUT="${2:-}"; shift 2 ;;
    --provision) PROVISION=1; shift ;;
    --dry-run)   DRY=1; shift ;;
    -h|--help)   usage; exit 0 ;;
    *) echo "error: unknown argument: $1" >&2; usage; exit 2 ;;
  esac
done

[[ "$N" =~ ^[1-9][0-9]*$ ]] || { echo "error: -n N is required (N >= 1)" >&2; usage; exit 2; }
[ -n "$SEED" ] || SEED=$(( $(date +%s) % 1000000 ))
[[ "$SEED" =~ ^[0-9]+$ ]] || { echo "error: --seed must be a non-negative integer" >&2; exit 2; }
case "$SCENARIO" in
  frontal) SCN=frontal ;;
  rear_end|rear-end) SCENARIO=rear_end; SCN=rear-end ;;
  *) echo "error: --scenario must be frontal or rear_end" >&2; exit 2 ;;
esac
[ -d "$VM" ] || { echo "error: no VM directory $VM" >&2; exit 2; }
VM="$(cd "$VM" && pwd)"
[ -f "$VM/output/options" ] || { echo "error: $VM is not a built image" >&2; exit 2; }
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
[ -n "$OUT" ] || OUT="$ROOT/build/plug-pull/$STAMP"
mkdir -p "$OUT" || exit 2
OUT="$(cd "$OUT" && pwd)"
if [ -e "$OUT/verdicts.txt" ] || [ -e "$OUT/runs.csv" ]; then
  echo "error: $OUT already holds a campaign" >&2; exit 2
fi

PIDF="$VM/output/qemu.pid"
CONSOLE="$VM/output/console.log"
STARTED="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
GIT_COMMIT="$(git -C "$ROOT" rev-parse HEAD 2>/dev/null || echo unknown)"
# uncommitted changes to the code the campaign runs (src, image, host)
GIT_DIRTY=false
[ -n "$(git -C "$ROOT" status --porcelain -- src image host Makefile 2>/dev/null)" ] && GIT_DIRTY=true
RUNS_DONE=0
RUNS_SCORED=0
HARNESS_ERRORS=0
CORRUPT_SEEN=0
STOPPED_EARLY=""
PLUG_BG=""

log() {
  local line
  line="[campaign $(date -u +%H:%M:%S)] $*"
  echo "$line" >&2
  echo "$line" >>"$OUT/campaign.log"
}

# Run a command with a time limit (macOS has no timeout(1)).
limit() { local s="$1"; shift; perl -e 'alarm shift @ARGV; exec @ARGV or die "exec: $!\n"' "$s" "$@"; }
tssh() { limit "${TSSH_LIMIT:-60}" "$T" ssh "$@"; }

qemu_alive() {
  [ -f "$PIDF" ] || return 1
  local p; p="$(cat "$PIDF" 2>/dev/null)"
  [[ "$p" =~ ^[0-9]+$ ]] || return 1
  ps -p "$p" -o comm= 2>/dev/null | grep -q qemu
}

stop_qemu() {
  qemu_alive || return 0
  local p; p="$(cat "$PIDF")"
  kill -9 "$p" 2>/dev/null
  local i
  for i in $(seq 1 100); do qemu_alive || return 0; sleep 0.2; done
  log "QEMU pid $p did not exit"
  return 1
}

write_meta() {
  local finished="${1:-}"
  RUNS_PLANNED="$N" RUNS_DONE="$RUNS_DONE" RUNS_SCORED="$RUNS_SCORED" \
  HARNESS_ERRORS="$HARNESS_ERRORS" SEED="$SEED" SCENARIO="$SCENARIO" \
  GIT_COMMIT="$GIT_COMMIT" GIT_DIRTY="$GIT_DIRTY" STARTED="$STARTED" FINISHED="$finished" DRY="$DRY" \
  PROVISION="$PROVISION" STOPPED_EARLY="$STOPPED_EARLY" STORE_START="${STORE_START:-}" \
  python3 - "$OUT/meta.json" <<'EOF'
import json, os, sys
e = os.environ
meta = {
    "runs_planned": int(e["RUNS_PLANNED"]),
    "runs_done": int(e["RUNS_DONE"]),
    "runs_scored": int(e["RUNS_SCORED"]),
    "harness_errors": int(e["HARNESS_ERRORS"]),
    "seed": int(e["SEED"]),
    "seed_rule": "run i uses plug-pull.sh --seed seed+i",
    "kill_delay_rule": "plug-pull.sh: 0..400 ms after CRASH_START on the serial console, then kill -9 QEMU",
    "scenario": e["SCENARIO"],
    "disk": "raw qnx6, sync=mandatory, icheck=enable",
    "qemu_drive": "format=raw,cache=directsync,aio=threads",
    "fresh_disk_at_start": e["PROVISION"] == "1",
    "store_newest_seq_at_start": int(e["STORE_START"]) if e["STORE_START"] else None,
    "dry_run": e["DRY"] == "1",
    "git_commit": e["GIT_COMMIT"],
    "git_dirty": e["GIT_DIRTY"] == "true",
    "started_utc": e["STARTED"],
    "finished_utc": e["FINISHED"] or None,
}
if e["STOPPED_EARLY"]:
    meta["stopped_early"] = e["STOPPED_EARLY"]
with open(sys.argv[1] + ".tmp", "w") as f:
    json.dump(meta, f, indent=2)
    f.write("\n")
os.replace(sys.argv[1] + ".tmp", sys.argv[1])
EOF
}

on_interrupt() {
  trap - INT TERM
  log "interrupted: stopping plug-pull and QEMU"
  [ -n "$PLUG_BG" ] && kill "$PLUG_BG" 2>/dev/null
  stop_qemu
  STOPPED_EARLY="interrupted"
  write_meta "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 130
}
trap on_interrupt INT TERM

# Wait for one boot: 0 armed and ssh answers, 1 hung or QEMU died,
# 3 the evidence disk did not mount.
wait_ready() {
  local start=$SECONDS err_at=""
  while [ $((SECONDS - start)) -lt "$BOOT_TIMEOUT" ]; do
    qemu_alive || { log "QEMU exited during boot"; return 1; }
    if grep -q 'edr-recorder: armed on' "$CONSOLE" 2>/dev/null; then
      TSSH_LIMIT=20 tssh true >/dev/null 2>&1 && return 0
    elif grep -q 'amber-edr-disk: ERROR' "$CONSOLE" 2>/dev/null; then
      # SLM retries the mount a few times; give it a minute before deciding.
      [ -n "$err_at" ] || err_at=$SECONDS
      [ $((SECONDS - err_at)) -ge 60 ] && return 3
    fi
    sleep 2
  done
  log "boot did not arm within ${BOOT_TIMEOUT}s"
  return 1
}

# Boot (stopping any running QEMU first), retrying a hang once.
# $1: where to keep the console of a failed attempt.
boot_fresh() {
  local keep="$1" attempt rc
  for attempt in 1 2; do
    stop_qemu || return 1
    log "booting the VM (attempt $attempt)"
    if ! limit 60 "$ROOT/host/qemu/run.sh" "$VM" >>"$OUT/campaign.log" 2>&1; then
      log "run.sh failed"
      rc=1
    else
      wait_ready; rc=$?
    fi
    [ $rc -eq 0 ] && return 0
    [ -f "$CONSOLE" ] && cp "$CONSOLE" "$keep/console-failed-boot-$attempt.log"
    [ $rc -eq 3 ] && return 3
  done
  return 1
}

# The running VM is usable as-is when this boot has not seen a crash yet.
fresh_and_ready() {
  qemu_alive || return 1
  [ -f "$CONSOLE" ] || return 1
  grep -q 'CRASH_START' "$CONSOLE" && return 1
  grep -q 'edr-recorder: armed on' "$CONSOLE" || return 1
  TSSH_LIMIT=20 tssh true >/dev/null 2>&1
}

# Newest committed seq in a listing of event files on stdin (0 if none).
newest_seq() { sed -nE 's/^event_0*([0-9]+)_(pre|full)\.edr$/\1/p' | sort -n | tail -1 | grep . || echo 0; }

target_newest_seq() {
  local listing
  listing="$(tssh 'ls /data/edr')" || return 1
  printf '%s\n' "$listing" | newest_seq
}

copy_records() {
  local dst="$1"
  rm -rf "$dst"; mkdir -p "$dst"
  TSSH_LIMIT=120 tssh 'cd /data/edr || exit 1
    set -- $(ls | grep -E "^(commit\.log|pubkey|event_[0-9]+_(pre|full)\.(edr|tmp))$")
    [ $# -gt 0 ] || exit 0
    tar cf - "$@"' >"$dst.tar" || { rm -f "$dst.tar"; return 1; }
  if [ -s "$dst.tar" ]; then
    tar xf "$dst.tar" -C "$dst" || { rm -f "$dst.tar"; return 1; }
  fi
  rm -f "$dst.tar"
}

# The phase-1 deadline verdict the recorder printed on the console before the
# cut (ON_TIME, LATE, FAILED, or NONE when no line made it out). score.py's
# phase1 comes from commit.log on the disk instead; the two can differ when
# the cut lands before commit.log reaches the disk.
console_phase1() {
  local l
  l="$(grep -E "^edr-recorder: record $2 pre " "$1" 2>/dev/null | tail -1)"
  case "$l" in
    *"commit within deadline"*) echo ON_TIME ;;
    *"commit LATE"*) echo LATE ;;
    *FAILED*) echo FAILED ;;
    *) echo NONE ;;
  esac
}

# Start the scenario: straight over telemetry, else through the dashboard.
trigger() {
  python3 - "$SCN" "$TEL" "$DASH" <<'EOF'
import json, socket, sys, time, urllib.request
name, tel, dash = sys.argv[1:4]
host, port = tel.rsplit(":", 1)
try:
    s = socket.create_connection((host, int(port)), timeout=3)
    s.settimeout(2.5)
    try:
        data = s.recv(4096)
    except OSError:
        data = b""
    if b"{" in data:
        # vehicle-sim accepted us (it is streaming): only now send the command,
        # so nothing is left queued behind another client.
        s.sendall(f"scenario {name}\n".encode())
        time.sleep(0.3)
        s.close()
        print("telemetry")
        sys.exit(0)
    s.close()
except OSError:
    pass
if dash:
    req = urllib.request.Request(
        dash.rstrip("/") + "/api/scenario",
        data=json.dumps({"name": name}).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=5) as r:
            if json.loads(r.read() or b"{}").get("ok"):
                print("dashboard")
                sys.exit(0)
    except Exception:
        pass
sys.exit(1)
EOF
}

# --- one-time setup ---------------------------------------------------------
for f in "$T" "$PLUG" "$SCORE" "$TOTAL" "$ROOT/host/qemu/run.sh"; do
  [ -f "$f" ] || { echo "error: missing $f" >&2; exit 2; }
done
log "building the host edr-verify (make HOST=1)"
make -C "$ROOT" HOST=1 build/host/edr-verify >>"$OUT/campaign.log" 2>&1 ||
  { log "make HOST=1 build/host/edr-verify failed"; exit 2; }
[ -x "$VERIFY_BIN" ] || { log "no $VERIFY_BIN"; exit 2; }
: >"$OUT/verdicts.txt"
: >"$OUT/harness_errors.txt"
echo "run,seed,kill_delay_ms,verdict,phase1,phase1_console,crash_seq,boot_verify,trigger,note" >"$OUT/runs.csv"
log "campaign: $N runs, seed $SEED, scenario $SCENARIO, out $OUT$([ $DRY = 1 ] && echo ', dry run')"
write_meta ""

if [ $PROVISION = 1 ]; then
  log "formatting a new evidence disk (provision-edr-disk.sh --force)"
  stop_qemu || exit 3
  if ! limit 900 "$ROOT/host/qemu/provision-edr-disk.sh" "$VM" --force >>"$OUT/campaign.log" 2>&1; then
    log "provisioning failed (see campaign.log)"; STOPPED_EARLY="provisioning failed"
    write_meta "$(date -u +%Y-%m-%dT%H:%M:%SZ)"; exit 3
  fi
fi

harness_error() {  # run seed delay crash_seq note
  HARNESS_ERRORS=$((HARNESS_ERRORS + 1))
  HARNESS_IN_A_ROW=$((HARNESS_IN_A_ROW + 1))
  echo "run=$1 $5" >>"$OUT/harness_errors.txt"
  echo "$1,$2,$3,harness-error,,,$4,,,$5" >>"$OUT/runs.csv"
  log "run $1: harness error: $5"
}

HARNESS_IN_A_ROW=0
for i in $(seq 1 "$N"); do
  [ $HARNESS_IN_A_ROW -ge $MAX_HARNESS_IN_A_ROW ] && {
    STOPPED_EARLY="$MAX_HARNESS_IN_A_ROW harness errors in a row"; log "stopping: $STOPPED_EARLY"; break; }
  run="$(printf '%03d' "$i")"
  RD="$OUT/run-$run"
  mkdir -p "$RD"
  seed_i=$((SEED + i))
  RUNS_DONE=$i

  # 1. fresh boot, armed
  if ! fresh_and_ready; then
    boot_fresh "$RD"; rc=$?
    if [ $rc -eq 3 ]; then
      harness_error "$run" "$seed_i" "" "" "the evidence disk did not mount before the cut (no power cut in this run)"
      STOPPED_EARLY="evidence disk did not mount before run $run"; break
    elif [ $rc -ne 0 ]; then
      harness_error "$run" "$seed_i" "" "" "boot before the cut did not arm (twice)"; continue
    fi
  fi

  # 2. pre-run state
  pre="$(target_newest_seq)" || { harness_error "$run" "$seed_i" "" "" "ssh listing of /data/edr failed"; stop_qemu; continue; }
  [ -n "${STORE_START:-}" ] || STORE_START="$pre"
  pid="$(cat "$PIDF")"
  log "run $run: seed $seed_i, newest seq on disk $pre, QEMU pid $pid"

  # 3. arm the harness, then start the scenario
  plug_args=(--serial "$CONSOLE" --pid "$pid" --seed "$seed_i" --timeout "$CRASH_TIMEOUT")
  [ $DRY = 1 ] && plug_args+=(--dry-run)
  bash "$PLUG" "${plug_args[@]}" >"$RD/plug-pull.txt" 2>&1 &
  PLUG_BG=$!
  sleep 0.3
  path=""
  for attempt in 1 2 3 4 5; do
    path="$(trigger)" && break
    path=""; sleep 3
  done
  if [ -z "$path" ]; then
    kill "$PLUG_BG" 2>/dev/null; wait "$PLUG_BG" 2>/dev/null; PLUG_BG=""
    harness_error "$run" "$seed_i" "" "" "could not start the scenario (telemetry and dashboard both refused)"
    stop_qemu; continue
  fi
  log "run $run: scenario $SCN started via $path"
  wait "$PLUG_BG"; prc=$?; PLUG_BG=""
  delay="$(sed -n 's/^delay_ms=\([0-9][0-9]*\) .*/\1/p' "$RD/plug-pull.txt" | head -1)"
  crash_seq="$(sed -n 's/.*CRASH_START seq=\([0-9][0-9]*\).*/\1/p' "$CONSOLE" | head -1)"
  if [ $prc -ne 0 ] || [ -z "$delay" ]; then
    cp "$CONSOLE" "$RD/console-crash.log" 2>/dev/null
    harness_error "$run" "$seed_i" "$delay" "$crash_seq" "plug-pull.sh exit $prc: $(tr '\n' ' ' <"$RD/plug-pull.txt" | tr ',' ';')"
    stop_qemu; continue
  fi
  if [ $DRY = 1 ]; then
    # no cut: let the full record land, flush, then stop QEMU
    for _ in $(seq 1 60); do
      grep -q "record $crash_seq full committed" "$CONSOLE" && break; sleep 0.5
    done
    TSSH_LIMIT=30 tssh sync >/dev/null 2>&1
    stop_qemu
  else
    for _ in $(seq 1 50); do qemu_alive || break; sleep 0.1; done
    qemu_alive && { log "run $run: QEMU still alive after the kill"; stop_qemu; }
  fi
  cp "$CONSOLE" "$RD/console-crash.log"
  log "run $run: cut ${delay} ms after CRASH_START seq=$crash_seq"
  [ "$crash_seq" = "$((pre + 1))" ] || log "run $run: note: CRASH_START seq=$crash_seq, expected $((pre + 1))"

  # 4. boot again
  boot_fresh "$RD"; rc=$?
  if [ $rc -eq 3 ]; then
    cp "$VM/edr-raw.img" "$RD/edr-raw-after-cut.img"
    line="verdict=corrupt corrupt=1 phase1=NONE"
    echo "$line" >>"$OUT/verdicts.txt"
    echo "$run,$seed_i,$delay,corrupt,NONE,$(console_phase1 "$RD/console-crash.log" "$crash_seq"),$crash_seq,disk did not mount,$path,the evidence disk did not mount after the cut (copy in run-$run)" >>"$OUT/runs.csv"
    log "run $run: CORRUPT: the evidence disk did not mount after the cut"
    RUNS_SCORED=$((RUNS_SCORED + 1)); CORRUPT_SEEN=1
    STOPPED_EARLY="evidence disk did not mount after run $run"; break
  elif [ $rc -ne 0 ]; then
    harness_error "$run" "$seed_i" "$delay" "$crash_seq" "boot after the cut did not arm (twice); not scored"
    continue
  fi
  cp "$CONSOLE" "$RD/console-boot.log"
  grep -E '^(amber-edr-disk|amber-verify):' "$RD/console-boot.log" >"$RD/boot-verify.txt"
  bv_result="$(grep -E '^amber-verify: (PASS|FAIL)' "$RD/console-boot.log" | tail -1 | sed 's/^amber-verify: //')"
  bv_outcome="$(sed -n 's/^amber-verify: outcome: //p' "$RD/console-boot.log" | tail -1)"
  # the serial console ends lines with CR LF: drop the CRs before they reach runs.csv
  boot_verify="$(echo "${bv_result%% *} ${bv_outcome}" | tr -d '\r' | tr ',' ';' | sed 's/ *$//')"

  # 5. copy and score
  if ! copy_records "$RD/records" && ! copy_records "$RD/records"; then
    harness_error "$run" "$seed_i" "$delay" "$crash_seq" "copying /data/edr failed (twice); not scored"
    continue
  fi
  post="$(ls "$RD/records" | newest_seq)"
  python3 "$SCORE" "$RD/records" >"$RD/score.txt" 2>"$RD/score.err"; src=$?
  sline="$(grep -E '^verdict=' "$RD/score.txt" | tail -1)"
  if [ $src -eq 2 ] || [ -z "$sline" ]; then
    harness_error "$run" "$seed_i" "$delay" "$crash_seq" "score.py failed: $(tr '\n' ' ' <"$RD/score.err" | tr ',' ';')"
    continue
  fi
  note=""
  if [ "$post" -le "$pre" ] && [ "${sline#verdict=corrupt}" = "$sline" ]; then
    line="verdict=absent corrupt=0 phase1=NONE"
    note="no file of seq $((pre + 1)) survived; score.py on the chain said: $sline"
  else
    line="$sline"
    [ "$post" -gt $((pre + 1)) ] && note="newest seq $post is more than one past the pre-run $pre"
  fi
  echo "$line" >>"$OUT/verdicts.txt"
  RUNS_SCORED=$((RUNS_SCORED + 1)); HARNESS_IN_A_ROW=0
  verdict="$(echo "$line" | sed -n 's/^verdict=\([^ ]*\).*/\1/p')"
  phase1="$(echo "$line" | sed -n 's/.*phase1=\([A-Z_]*\).*/\1/p')"
  [ "$verdict" = corrupt ] && CORRUPT_SEEN=1
  echo "$run,$seed_i,$delay,$verdict,$phase1,$(console_phase1 "$RD/console-crash.log" "$crash_seq"),$crash_seq,$boot_verify,$path,$note" >>"$OUT/runs.csv"
  log "run $run: $line${note:+ ($note)}"
  write_meta ""
done

# --- totals -----------------------------------------------------------------
summary="$(python3 "$TOTAL" "$OUT/verdicts.txt")"
{ echo "$summary"; echo "harness_errors=$HARNESS_ERRORS"; } >"$OUT/summary.txt"
write_meta "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
log "summary: $summary harness_errors=$HARNESS_ERRORS"
echo "$summary harness_errors=$HARNESS_ERRORS"
echo "results: $OUT"
[ $CORRUPT_SEEN = 1 ] && exit 1
grep -q 'corrupt=[1-9]' "$OUT/summary.txt" && exit 1
[ -n "$STOPPED_EARLY" ] && exit 3
[ "$HARNESS_ERRORS" -gt 0 ] && exit 3
exit 0
