#!/usr/bin/env bash
# Amber - run the whole stack on the development host (no QNX needed):
# vehicle-sim + edr-recorder (host builds) + dashboard server.
#
#   host/dev.sh [--open] [--fresh] [--dir DIR] [--tel-port N] [--http-port N]
#
#   --open         open the dashboard in a browser with ?autoplay=frontal: a
#                  short highway drive, then a frontal crash that the recorder
#                  seals (what `make demo` runs). AMBER_NO_OPEN=1 only prints
#                  the address.
#   --fresh        delete the record directory first (a new store and key)
#   --dir DIR      record directory (default build/host/edr)
#   --tel-port N   vehicle telemetry port (default: the first free from 5600)
#   --http-port N  dashboard port (default: the first free from 8600)
#
# Ports picked automatically are never 2222, 5555 or 8563, which the QNX VM
# and its dashboard use. The old defaults are --tel-port 5555 --http-port 8563.
# Ctrl-C stops everything.
#
# The host programs share one shared-memory vehicle bus (/amber_vbus), so only
# one host stack can run at a time.
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
cd "$(dirname "$0")/.."

OPEN=0 FRESH=0 DIR=build/host/edr TEL_PORT= HTTP_PORT=
usage() { sed -n '2,22p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }
while [ $# -gt 0 ]; do
    case "$1" in
        --open) OPEN=1 ;;
        --fresh) FRESH=1 ;;
        --dir) DIR=${2:?}; shift ;;
        --tel-port) TEL_PORT=${2:?}; shift ;;
        --http-port) HTTP_PORT=${2:?}; shift ;;
        -h|--help) usage ;;
        *) echo "dev.sh: unknown option $1" >&2; usage ;;
    esac
    shift
done

command -v node >/dev/null || { echo "dev.sh: node is needed for the dashboard" >&2; exit 1; }

if pgrep -x vehicle-sim >/dev/null 2>&1 || pgrep -x edr-recorder >/dev/null 2>&1; then
    echo "dev.sh: a host vehicle-sim or edr-recorder is already running (pgrep -lx vehicle-sim)." >&2
    echo "        The host programs share one vehicle bus, so stop it first." >&2
    exit 1
fi

port_free() {
    node -e "const s=require('net').createServer();s.once('error',()=>process.exit(1));s.listen($1,'127.0.0.1',()=>s.close(()=>process.exit(0)))"
}
pick_port() {   # first free port from $1, skipping the VM's ports
    local p=$1
    while [ "$p" -lt $(($1 + 100)) ]; do
        case $p in 2222|5555|8563) ;; *) if port_free "$p"; then echo "$p"; return 0; fi ;; esac
        p=$((p + 1))
    done
    echo "dev.sh: no free port from $1" >&2
    return 1
}
if [ -n "$TEL_PORT" ]; then
    port_free "$TEL_PORT" || { echo "dev.sh: port $TEL_PORT is in use" >&2; exit 1; }
else
    TEL_PORT=$(pick_port 5600)
fi
if [ -n "$HTTP_PORT" ]; then
    port_free "$HTTP_PORT" || { echo "dev.sh: port $HTTP_PORT is in use" >&2; exit 1; }
else
    HTTP_PORT=$(pick_port 8600)
fi

echo "dev.sh: building the host programs (make HOST=1)"
make HOST=1 >/dev/null
[ "$FRESH" = 1 ] && rm -rf "$DIR"
mkdir -p "$DIR"

PIDS=()
stop() {
    trap - EXIT INT TERM
    [ ${#PIDS[@]} -gt 0 ] && kill "${PIDS[@]}" 2>/dev/null || true
    wait 2>/dev/null || true
    echo "dev.sh: stopped"
}
trap stop EXIT
trap 'exit 0' INT TERM

build/host/vehicle-sim -p "$TEL_PORT" &
PIDS+=($!)
sleep 0.3
build/host/edr-recorder -d "$DIR" &
PIDS+=($!)
AMBER_TEL="127.0.0.1:$TEL_PORT" AMBER_HTTP="$HTTP_PORT" \
    AMBER_VERIFY="build/host/edr-verify -d $DIR -j" node host/server.mjs &
PIDS+=($!)

URL="http://127.0.0.1:$HTTP_PORT/"
[ "$OPEN" = 1 ] && URL="${URL}?autoplay=frontal"
for _ in $(seq 1 50); do
    curl -fs -o /dev/null "http://127.0.0.1:$HTTP_PORT/" && break
    sleep 0.2
done
echo "dev.sh: dashboard at $URL (telemetry on $TEL_PORT, records in $DIR). Ctrl-C stops."
if [ "$OPEN" = 1 ] && [ "${AMBER_NO_OPEN:-0}" != 1 ]; then
    if command -v open >/dev/null && [ "$(uname -s)" = Darwin ]; then
        open "$URL"
    elif command -v xdg-open >/dev/null; then
        xdg-open "$URL" >/dev/null 2>&1 &
    else
        echo "dev.sh: open $URL in a browser"
    fi
fi

# run until Ctrl-C or until one of the programs exits
while :; do
    for p in "${PIDS[@]}"; do
        if ! kill -0 "$p" 2>/dev/null; then
            echo "dev.sh: a program exited (pid $p); stopping the rest" >&2
            exit 1
        fi
    done
    sleep 1
done
