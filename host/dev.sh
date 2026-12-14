#!/usr/bin/env bash
# Amber - run the whole stack on the development host (no QNX needed):
# vehicle-sim + edr-recorder (host builds) + dashboard server.
# Records go to build/host/edr. Ctrl-C stops everything.
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
cd "$(dirname "$0")/.."
make HOST=1 >/dev/null
DIR=build/host/edr
mkdir -p "$DIR"
trap 'kill 0' EXIT
build/host/vehicle-sim -p 5555 &
sleep 0.3
build/host/edr-recorder -d "$DIR" &
AMBER_VERIFY="build/host/edr-verify -d $DIR -j" node host/server.mjs
