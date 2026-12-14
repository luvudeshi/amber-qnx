#!/bin/bash
# Build the Amber QNX build image and (re)create the long-running container.
# Your Mac home folder is mounted at the same path inside the container, so
# ~/qnx800 and this repo have identical paths on both sides.
#
#   docker/container.sh          build image + start container "amber-qnx-build"
#   docker/container.sh shell    open a shell in it (QNX env sourced if installed)
#
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
cd "$(dirname "$0")"

IMAGE=amber-qnx-build
NAME=amber-qnx-build

if [ "${1:-}" = "shell" ]; then
    exec docker exec -it "$NAME" bash -c \
        '[ -f "$HOME/qnx800/qnxsdp-env.sh" ] && source "$HOME/qnx800/qnxsdp-env.sh" >/dev/null; exec bash'
fi

docker build --platform linux/amd64 -t "$IMAGE" \
    --build-arg USER_NAME="$(id -un)" \
    --build-arg USER_ID="$(id -u)" \
    --build-arg GROUP_ID="$(id -g)" \
    --build-arg HOME_DIR="$HOME" \
    .

docker rm -f "$NAME" >/dev/null 2>&1 || true
docker run -d --name "$NAME" --platform linux/amd64 \
    -v "$HOME:$HOME" -w "$HOME" \
    "$IMAGE" sleep infinity >/dev/null
echo "container '$NAME' is running"
