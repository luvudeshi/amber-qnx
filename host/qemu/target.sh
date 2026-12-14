#!/usr/bin/env bash
# Amber - talk to the QNX target booted by host/qemu/run.sh.
#   host/qemu/target.sh ssh [command...]     run a command (or open a shell)
#   host/qemu/target.sh push <file>... <dir>  copy files to the target
# Uses the VM-only key ~/.ssh/amber_qnx_ed25519 (baked into the image with
# mkqnximage --ssh-ident). Override with AMBER_KEY / AMBER_SSH_PORT.
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
KEY="${AMBER_KEY:-$HOME/.ssh/amber_qnx_ed25519}"
PORT="${AMBER_SSH_PORT:-2222}"
OPTS=(-i "$KEY" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout=10)
cmd="${1:-ssh}"; shift || true
case "$cmd" in
  ssh)  exec ssh "${OPTS[@]}" -p "$PORT" root@127.0.0.1 "$@" ;;
  push) dest="${@: -1}"; set -- "${@:1:$(($#-1))}"
        exec scp "${OPTS[@]}" -P "$PORT" "$@" "root@127.0.0.1:$dest" ;;
  *) echo "usage: $0 ssh [cmd] | push <file>... <dir>" >&2; exit 2 ;;
esac
