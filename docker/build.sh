#!/bin/bash
# Run `make` for QNX inside the build container.
#   docker/build.sh [make args...]      e.g. docker/build.sh ARCH=aarch64le
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
exec docker exec -i amber-qnx-build bash -c \
    "source \"\$HOME/qnx800/qnxsdp-env.sh\" >/dev/null && cd \"$REPO\" && make $*"
