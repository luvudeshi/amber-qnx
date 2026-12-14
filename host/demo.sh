#!/usr/bin/env bash
# Amber - get everything ready for recording the demo video.
#
#   host/demo.sh [--host] [--port N]          check and start what the demo needs
#   host/demo.sh [--host] [--port N] scenes   then drive the scenarios on cue
#   host/demo.sh [--host] stop                stop what demo.sh itself started
#
# Default (QNX in QEMU):
#   - checks that the QNX VM from host/qemu/run.sh is running. It never starts,
#     stops or rebuilds the VM: if it is down, it prints the command to boot it.
#   - starts the dashboard (host/server.mjs) on port 8563, or reuses the Amber
#     dashboard already serving there.
#   - checks Ollama and the qwen2.5:3b model (it never downloads anything).
#   - checks the dashboard's link to the vehicle and reads the records.
#   - prints the URL and the pre-flight checklist from docs/demo-script.md.
#
# --host runs the host-only stack instead (no QNX): vehicle-sim and
# edr-recorder built for this computer, records in build/demo/edr, dashboard on
# port 8564 by default so it never takes over a dashboard that reads the VM.
#
# scenes: press Enter at each cue to send the next scenario through the
# dashboard (POST /api/scenario). Default order: highway frontal. Name your own:
#   host/demo.sh scenes highway hard-brake frontal
#
# Safe to re-run: what is already running is reused, not restarted.
# The video uses the hardened image (build/vm-hardened: signed read-only
# /system, pathtrust, secure-mode policy) when it is built; build/vm, the open
# image, is the fallback. Without AMBER_VM, demo.sh checks whichever of the two
# is running (only one may run at a time: both use ports 2222 and 5555).
# Settings: AMBER_VM (VM dir, default as above), AMBER_MODEL (default
# qwen2.5:3b), OLLAMA_URL (default http://127.0.0.1:11434), AMBER_DEMO_TEL
# (--host telemetry port, default 5655), AMBER_SSH_PORT (VM ssh, default 2222).
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

HOSTMODE=0; PORT=""; CMD=up; SCENES=()
while [ $# -gt 0 ]; do
  case "$1" in
    --host) HOSTMODE=1 ;;
    --port) PORT="${2:?--port needs a number}"; shift ;;
    --port=*) PORT="${1#--port=}" ;;
    up|scenes|stop) CMD="$1" ;;
    idle|highway|hard-brake|rear-end|frontal|pothole) SCENES+=("$1") ;;
    -h|--help) sed -n '2,29p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "demo.sh: unknown argument '$1' (try --help)" >&2; exit 2 ;;
  esac
  shift
done
if [ -n "$PORT" ] && ! [[ "$PORT" =~ ^[0-9]+$ ]]; then echo "demo.sh: --port needs a number" >&2; exit 2; fi

qemu_up() { local f="$1/output/qemu.pid"; [ -f "$f" ] && ps -p "$(cat "$f" 2>/dev/null)" -o comm= 2>/dev/null | grep -q qemu; }
if [ -n "${AMBER_VM:-}" ]; then VM="$AMBER_VM"
elif qemu_up "$ROOT/build/vm-hardened"; then VM="$ROOT/build/vm-hardened"
elif qemu_up "$ROOT/build/vm"; then VM="$ROOT/build/vm"
elif [ -f "$ROOT/build/vm-hardened/output/ifs.bin" ]; then VM="$ROOT/build/vm-hardened"
else VM="$ROOT/build/vm"; fi
MODEL="${AMBER_MODEL:-qwen2.5:3b}"
OLLAMA="${OLLAMA_URL:-http://127.0.0.1:11434}"
HOST_TEL="${AMBER_DEMO_TEL:-5655}"
SSH_PORT="${AMBER_SSH_PORT:-2222}"
STATE="$ROOT/build/demo"                          # pid files and logs of what demo.sh started
if [ $HOSTMODE = 1 ]; then
  PORT="${PORT:-8564}"; TEL="127.0.0.1:$HOST_TEL"; RECDIR="$STATE/edr"; TAG=host
else
  PORT="${PORT:-8563}"; TEL="127.0.0.1:5555"; TAG=vm
fi
URL="http://127.0.0.1:$PORT/"
mkdir -p "$STATE"

if [ -t 1 ]; then B=$'\e[1m'; G=$'\e[32m'; Y=$'\e[33m'; R=$'\e[31m'; N=$'\e[0m'; else B=; G=; Y=; R=; N=; fi
ok()   { printf '  %sok%s    %s\n' "$G" "$N" "$*"; }
warn() { printf '  %scheck%s %s\n' "$Y" "$N" "$*"; WARNINGS=$((WARNINGS + 1)); }
bad()  { printf '  %sfix%s   %s\n' "$R" "$N" "$*"; PROBLEMS=$((PROBLEMS + 1)); }
hint() { printf '          %s\n' "$*"; }
WARNINGS=0; PROBLEMS=0

alive() { [ -n "${1:-}" ] && kill -0 "$1" 2>/dev/null; }
pidof_file() { [ -f "$1" ] && cat "$1" 2>/dev/null || true; }
listening() { lsof -nP -iTCP:"$1" -sTCP:LISTEN -t >/dev/null 2>&1; }
is_amber() { curl -s --max-time 3 "http://127.0.0.1:$1/" 2>/dev/null | grep -q '<title>Amber'; }

# The dashboard's first server-sent event says whether it reaches vehicle-sim, and where.
link_state() {
  curl -s -N --max-time 2 "${URL}events" 2>/dev/null | grep -m1 '"type":"link"' | sed 's/^data: //' || true
}

stop_ours() {
  local any=0
  for f in "$STATE"/*.pid; do
    [ -e "$f" ] || continue
    local p; p="$(pidof_file "$f")"
    if alive "$p"; then kill "$p" 2>/dev/null && echo "stopped $(basename "$f" .pid) (pid $p)"; any=1; fi
    rm -f "$f"
  done
  [ $any = 1 ] || echo "nothing started by demo.sh is running"
}

if [ "$CMD" = stop ]; then stop_ours; exit 0; fi

# Start a background process once; reuse it while its pid file names a live process.
start_once() {   # name, then the command
  local name="$1"; shift
  local pf="$STATE/$name.pid" p
  p="$(pidof_file "$pf")"
  if alive "$p"; then ok "$name already running (pid $p), reused"; return 0; fi
  nohup "$@" >"$STATE/$name.log" 2>&1 &
  echo $! >"$pf"
  sleep 0.5
  if alive "$(pidof_file "$pf")"; then ok "$name started (pid $(pidof_file "$pf")), log build/demo/$name.log"
  else bad "$name exited at once; see build/demo/$name.log"; tail -3 "$STATE/$name.log" | sed 's/^/          /'; return 1; fi
}

echo "${B}Amber demo pre-flight${N} ($([ $HOSTMODE = 1 ] && echo 'host-only stack, no QNX' || echo 'QNX 8.0 in QEMU'))"

# ---------------------------------------------------------------- 1. the vehicle side
if [ $HOSTMODE = 0 ]; then
  echo "${B}QNX target${N}"
  qpid=""
  [ -f "$VM/output/qemu.pid" ] && qpid="$(cat "$VM/output/qemu.pid" 2>/dev/null || true)"
  if alive "$qpid"; then
    ok "QEMU is running (pid $qpid, $VM)"
    case "$VM" in
      *vm-hardened*) ok "hardened image: the one the video uses" ;;
      *) [ -f "$ROOT/build/vm-hardened/output/ifs.bin" ] &&
           warn "this is the open image (fallback); the video uses build/vm-hardened. Stop this VM, then: host/qemu/run.sh build/vm-hardened" ;;
    esac
    if listening "$SSH_PORT"; then ok "ssh forward is listening on 127.0.0.1:$SSH_PORT"
    else bad "nothing listens on 127.0.0.1:$SSH_PORT; the VM may still be booting"; fi
    if [ -f "$VM/output/console.log" ]; then
      grep -q 'amber-verify: PASS' "$VM/output/console.log" && ok "boot check printed 'amber-verify: PASS'" \
        || warn "no 'amber-verify: PASS' in the console log yet (still booting, or the boot check failed)"
      grep -q 'edr-recorder: armed' "$VM/output/console.log" && ok "recorder armed (console log)" \
        || warn "no 'edr-recorder: armed' in the console log yet"
      if grep -q 'against the key in /system/etc/amber/pubkey' "$VM/output/console.log"; then
        ok "boot check used the key pinned in the signed /system"
      fi
    fi
    if [ "${AMBER_DEMO_NO_SSH:-0}" != 1 ]; then
      procs="$("$ROOT/host/qemu/target.sh" ssh 'pidin -f an 2>/dev/null' 2>/dev/null || true)"
      if [ -z "$procs" ]; then warn "could not run pidin over ssh (host/qemu/target.sh ssh)"
      else
        for p in vehicle-sim edr-recorder edr-mgr decoy-infotainment; do
          grep -q "$p" <<<"$procs" && ok "$p is running on the target" || warn "$p is not running on the target"
        done
      fi
    fi
  else
    bad "the QNX VM is not running. Boot it, then run this again:"
    hint "host/qemu/run.sh ${VM#"$ROOT"/}"
    hint "(no image yet? image/build-image.sh builds build/vm; docs/security.md says how to build build/vm-hardened)"
  fi
else
  echo "${B}Host-only stack${N}"
  make HOST=1 >/dev/null
  mkdir -p "$RECDIR"
  # vehicle-sim and edr-recorder share one fixed shared-memory bus (/amber_vbus):
  # a second pair on this computer would fight over it.
  others="$(pgrep -f 'build/host/(vehicle-sim|edr-recorder)' || true)"
  ours="$(pidof_file "$STATE/vehicle-sim.pid") $(pidof_file "$STATE/edr-recorder.pid")"
  foreign=""
  for p in $others; do [[ " $ours " == *" $p "* ]] || foreign="$foreign $p"; done
  if [ -n "$foreign" ]; then
    bad "another host vehicle-sim or edr-recorder is running (pid$foreign); they share one vehicle bus."
    hint "Stop it first (for example the one host/dev.sh started), then run this again."
    exit 1
  fi
  if listening "$HOST_TEL" && ! alive "$(pidof_file "$STATE/vehicle-sim.pid")"; then
    bad "port $HOST_TEL is taken by something else; set AMBER_DEMO_TEL to a free port"; exit 1
  fi
  start_once vehicle-sim build/host/vehicle-sim -p "$HOST_TEL" || exit 1
  start_once edr-recorder build/host/edr-recorder -d "$RECDIR" || exit 1
fi

# ---------------------------------------------------------------- 2. dashboard
echo "${B}Dashboard${N}"
if is_amber "$PORT"; then
  ok "the Amber dashboard is already serving $URL, reused"
elif listening "$PORT"; then
  bad "port $PORT is in use by something that is not the Amber dashboard; pick another with --port"
  exit 1
else
  envs=(AMBER_HTTP="$PORT" AMBER_TEL="$TEL")
  if [ $HOSTMODE = 1 ]; then envs+=(AMBER_VERIFY="build/host/edr-verify -d $RECDIR -j"); fi
  start_once "dashboard-$TAG" env "${envs[@]}" node host/server.mjs || exit 1
  for _ in 1 2 3 4 5 6 7 8 9 10; do is_amber "$PORT" && break; sleep 0.3; done
  is_amber "$PORT" || bad "the dashboard did not answer on $URL; see build/demo/dashboard-$TAG.log"
fi
link="$(link_state)"
if [[ "$link" == *'"connected":true'* ]]; then
  ok "dashboard is connected to the vehicle ($(sed 's/.*"target":"\([^"]*\)".*/\1/' <<<"$link"))"
  [[ "$link" == *"\"target\":\"$TEL\""* ]] || warn "the reused dashboard reads telemetry from a different place than $TEL"
else
  sleep 1.5; link="$(link_state)"
  if [[ "$link" == *'"connected":true'* ]]; then ok "dashboard is connected to the vehicle"
  else bad "dashboard is not connected to vehicle-sim yet ($TEL)"; fi
fi
recs="$(curl -s --max-time 20 "${URL}api/records" 2>/dev/null || true)"
if [ -n "$recs" ]; then
  summary="$(node -e '
    let d; try { d = JSON.parse(process.argv[1]); } catch { console.log("bad"); process.exit(); }
    if (!d.ok) { console.log("err " + (d.error || "").slice(0, 120)); process.exit(); }
    const r = d.records || [];
    const ev = new Set(r.map((x) => x.seq)).size;
    console.log(`ok ${r.length} ${ev} ${d.failures || 0} ${d.key_pinned ? "pinned" : "unpinned"}`);
  ' "$recs")"
  case "$summary" in
    ok*) read -r _ files events failures pinned <<<"$summary"
         if [ "$failures" = 0 ]; then ok "records: $files files from $events crash(es), all verified, signing key $pinned"
         else bad "records: $failures of $files files failed verification"; fi ;;
    err*) bad "could not read the records: ${summary#err }" ;;
    *) warn "could not parse /api/records" ;;
  esac
else
  warn "no answer from ${URL}api/records"
fi

# ---------------------------------------------------------------- 3. AI reader
echo "${B}AI reconstruction${N}"
tags="$(curl -s --max-time 3 "$OLLAMA/api/tags" 2>/dev/null || true)"
if [ -z "$tags" ]; then
  warn "Ollama is not answering at $OLLAMA. Start the Ollama app (or 'ollama serve')."
  hint "Without it the reader falls back to its fixed template summary."
elif grep -q "\"name\":\"$MODEL\"" <<<"$tags"; then
  ok "Ollama is up and has $MODEL"
  hint "Warm it up once before recording: run one reconstruction, so the first click is not the slow one."
else
  warn "Ollama is up but $MODEL is not installed ('ollama pull $MODEL' while you are online)"
fi

# ---------------------------------------------------------------- 4. checklist
cat <<EOF

${B}Open${N} $URL

${B}Before you press record${N} (full list in docs/demo-script.md)
  - Browser window 1440 x 900, zoom 100 %, bookmarks bar and other tabs hidden.
  - Scroll to the top of the dashboard. The link light at the top right is green.
  - Run one crash and one reconstruction as a rehearsal, so the shelf is not empty and the model is warm.
  - Terminal for the pidin and scorecard shots: large font, dark theme, cleared.
  - Recorder: QuickTime (File > New Screen Recording) or OBS at 1440 x 900, 30 fps, no microphone
    if you record the voice-over separately. Turn on Do Not Disturb.
  - Cue the scenarios with:  host/demo.sh$([ $HOSTMODE = 1 ] && echo ' --host')$([ "$PORT" != "$([ $HOSTMODE = 1 ] && echo 8564 || echo 8563)" ] && echo " --port $PORT") scenes
EOF
[ $HOSTMODE = 1 ] && echo "  - Host-only mode shows no QNX processes and no tamper log. Use it to rehearse, not for the QNX shots."
echo
if [ $PROBLEMS -gt 0 ]; then echo "${R}$PROBLEMS thing(s) to fix${N}, $WARNINGS to check."
elif [ $WARNINGS -gt 0 ]; then echo "${Y}Ready, with $WARNINGS thing(s) to check.${N}"
else echo "${G}Ready to record.${N}"; fi

# ---------------------------------------------------------------- 5. scenes on cue
if [ "$CMD" = scenes ]; then
  [ ${#SCENES[@]} -gt 0 ] || SCENES=(highway frontal)
  cue() {
    case "$1" in
      highway)    echo "Drive on highway: the car cruises at 100 km/h, nothing is recorded." ;;
      hard-brake) echo "Emergency stop: hard braking from 80 km/h must not record." ;;
      pothole)    echo "Pothole: a sharp jolt at 60 km/h must not record." ;;
      rear-end)   echo "Rear-end crash from 50 km/h: records." ;;
      frontal)    echo "Frontal crash from 90 km/h: impact about 7.5 s after you press Enter, then slow motion and the amber seal." ;;
      idle)       echo "Park: the car comes to rest." ;;
    esac
  }
  echo
  echo "${B}Scenes${N}: ${SCENES[*]}  (Enter sends the next one, q then Enter quits)"
  for s in "${SCENES[@]}"; do
    printf '\n  next: %s\n  %s\n  press Enter to send ' "$s" "$(cue "$s")"
    read -r ans || exit 0
    [ "$ans" = q ] && exit 0
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 -X POST -H 'Content-Type: application/json' \
            -d "{\"name\":\"$s\"}" "${URL}api/scenario" || true)"
    case "$code" in
      200) printf '  %ssent%s %s\n' "$G" "$N" "$s" ;;
      503) printf '  %snot sent%s: the dashboard is not connected to vehicle-sim\n' "$R" "$N" ;;
      *)   printf '  %snot sent%s (HTTP %s)\n' "$R" "$N" "${code:-none}" ;;
    esac
  done
  echo
  echo "All scenes sent."
fi
