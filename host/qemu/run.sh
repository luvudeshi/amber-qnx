#!/usr/bin/env bash
# Amber - boot the QNX 8.0 image built by mkqnximage on a Mac (or Linux) host.
#
#   host/qemu/run.sh [vm-dir] [--fg]
#
# vm-dir is the mkqnximage directory (default: build/vm). Runs QEMU headless with
# user-mode networking and these port forwards on 127.0.0.1:
#   2222 -> target ssh (22)        5555 -> vehicle-sim telemetry (5555)
# Serial console is logged to <vm-dir>/output/console.log.
#
# Two disks:
#   output/disk-qemu.vmdk  the mkqnximage system disk (boot, /system, /data)
#   edr-raw.img            the raw evidence disk (/dev/hd1 on the target),
#                          mounted at /data/edr with sync=mandatory,icheck=enable
#                          by the image (amber-edr-mount). Plain raw bytes, no
#                          qcow2/vmdk layer: format=raw,cache=directsync,aio=threads.
#                          It lives in <vm-dir>/, not output/, so rebuilding the
#                          image keeps it. Create and format it once with
#                          host/qemu/provision-edr-disk.sh; this script never
#                          formats and refuses to boot without it.
# cache=directsync: every guest write reaches the host disk before it is
# acknowledged, so killing QEMU behaves like an honest power cut.
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
VM="${1:-$ROOT/build/vm}"
FG=0; [ "${2:-}" = "--fg" ] && FG=1
. "$VM/output/options"
cd "$VM"
EDR_DISK=edr-raw.img
if [ ! -f "$EDR_DISK" ]; then
  echo "error: no evidence disk $VM/$EDR_DISK" >&2
  echo "       create and format it once with: host/qemu/provision-edr-disk.sh $VM" >&2
  exit 1
fi
EDR_DRIVE="file=$EDR_DISK,format=raw,cache=directsync,aio=threads"
NET="user,id=net0,hostfwd=tcp:127.0.0.1:2222-:22,hostfwd=tcp:127.0.0.1:5555-:5555"
case "$OPT_ARCH" in
  x86_64)
    ARGS=(qemu-system-x86_64 -smp "$OPT_CPU" -cpu max -m "$OPT_RAM"
          -drive file=output/disk-qemu.vmdk,if=ide,index=0,id=drv0,cache=directsync
          -drive "$EDR_DRIVE,if=ide,index=1,id=edr0"
          -netdev "$NET" -device virtio-net-pci,netdev=net0,mac="$OPT_MACADDR"
          -object rng-random,filename=/dev/urandom,id=rng0 -device virtio-rng-pci,rng=rng0
          -kernel output/ifs.bin) ;;
  aarch64le)
    ACCEL=(-accel tcg -cpu cortex-a57)
    if [ "$(uname -s)" = Darwin ] && [ "$(uname -m)" = arm64 ]; then ACCEL=(-accel hvf -cpu host); fi
    ARGS=(qemu-system-aarch64 -machine virt "${ACCEL[@]}" -smp "$OPT_CPU" -m "$OPT_RAM"
          -drive file=output/disk-qemu.vmdk,if=none,id=drv0,cache=directsync -device virtio-blk-device,drive=drv0
          -drive "$EDR_DRIVE,if=none,id=edr0" -device virtio-blk-device,drive=edr0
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
