#!/usr/bin/env bash
# Amber - boot the QNX 8.0 image built by mkqnximage on a Mac (or Linux) host.
#
#   host/qemu/run.sh [vm-dir] [--fg]
#
# vm-dir is the mkqnximage directory (default: build/vm). Runs QEMU headless with
# user-mode networking and these port forwards on 127.0.0.1:
#   2222 -> target ssh (22)        5555 -> vehicle-sim telemetry (5555)
# Serial console is logged to <vm-dir>/output/console.log.
# cache=directsync: every guest write reaches the host disk before it is
# acknowledged, so killing QEMU behaves like an honest power cut.
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
VM="${1:-$ROOT/build/vm}"
FG=0; [ "${2:-}" = "--fg" ] && FG=1
. "$VM/output/options"
cd "$VM"
NET="user,id=net0,hostfwd=tcp:127.0.0.1:2222-:22,hostfwd=tcp:127.0.0.1:5555-:5555"
case "$OPT_ARCH" in
  x86_64)
    ARGS=(qemu-system-x86_64 -smp "$OPT_CPU" -cpu max -m "$OPT_RAM"
          -drive file=output/disk-qemu.vmdk,if=ide,id=drv0,cache=directsync
          -netdev "$NET" -device virtio-net-pci,netdev=net0,mac="$OPT_MACADDR"
          -object rng-random,filename=/dev/urandom,id=rng0 -device virtio-rng-pci,rng=rng0
          -kernel output/ifs.bin) ;;
  aarch64le)
    ACCEL=(-accel tcg -cpu cortex-a57)
    if [ "$(uname -s)" = Darwin ] && [ "$(uname -m)" = arm64 ]; then ACCEL=(-accel hvf -cpu host); fi
    ARGS=(qemu-system-aarch64 -machine virt "${ACCEL[@]}" -smp "$OPT_CPU" -m "$OPT_RAM"
          -drive file=output/disk-qemu.vmdk,if=none,id=drv0,cache=directsync -device virtio-blk-device,drive=drv0
          -netdev "$NET" -device virtio-net-device,netdev=net0,mac="$OPT_MACADDR"
          -object rng-random,filename=/dev/urandom,id=rng0 -device virtio-rng-device,rng=rng0
          -kernel output/ifs.bin) ;;
esac
ARGS+=(-pidfile output/qemu.pid)
if [ $FG = 1 ]; then
  exec "${ARGS[@]}" -nographic -serial mon:stdio
fi
rm -f output/console.log
"${ARGS[@]}" -display none -serial file:output/console.log -monitor none -daemonize
echo "QEMU started (pid $(cat output/qemu.pid)); console: $VM/output/console.log"
