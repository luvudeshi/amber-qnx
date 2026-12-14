#!/usr/bin/env bash
# Amber - create and format the raw evidence disk for /data/edr (one time).
#
#   host/qemu/provision-edr-disk.sh [vm-dir] [--force] [--size MiB]
#
# vm-dir is the mkqnximage directory (default: build/vm), built by
# image/build-image.sh. This is the ONLY place the evidence disk is formatted:
# the image never formats it at boot, because a disk that will not mount
# after a power cut is a failure to report, not to paper over.
#
# Steps:
#   1. Writes <vm-dir>/edr-raw.img: a raw, zero-filled image (default 64 MiB)
#      with a random marker in its first sector.
#   2. Boots the VM with host/qemu/run.sh (which attaches the image as the
#      second disk, /dev/hd1). That boot reports the blank disk as an error on
#      the console and the recorder refuses to start: expected here.
#   3. Checks that /dev/hd1 on the target carries the marker (so no other disk
#      can be formatted by mistake), copies the SDP's mkqnx6fs to /tmp on the
#      target and runs
#        mkqnx6fs -q -I crc32 -R 0750:60:60 -v amber-edr /dev/hd1
#      (-I crc32: inode checksums; -R: root directory edr:edr 0750), then
#      deletes the copy and runs chkqnx6fs.
#   4. Stops QEMU and boots again, then checks that the image mounted the disk
#      on /data/edr with sync=mandatory,icheck=enable (amber-edr-check) and
#      that edr-recorder is running. The VM is left running.
#
# The file lives in <vm-dir>/, not <vm-dir>/output/, so rebuilding the image
# (or mkqnximage --wipe) keeps the evidence. It refuses to overwrite an
# existing disk; --force deletes all the evidence on it and starts again.
# Stop the VM first (kill "$(cat <vm-dir>/output/qemu.pid)").
#
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
VM="$ROOT/build/vm"
FORCE=0
SIZE=64
while [ $# -gt 0 ]; do
  case "$1" in
    --force) FORCE=1; shift ;;
    --size) SIZE="${2:-}"; shift 2 ;;
    -h|--help) sed -n '2,32p' "$0"; exit 0 ;;
    -*) echo "error: unknown option $1" >&2; exit 2 ;;
    *) VM="$1"; shift ;;
  esac
done
[[ "$SIZE" =~ ^[0-9]+$ ]] && [ "$SIZE" -ge 16 ] || { echo "error: --size must be at least 16 (MiB)" >&2; exit 2; }
VM="$(cd "$VM" && pwd)"
DISK="$VM/edr-raw.img"
T="$ROOT/host/qemu/target.sh"

say()  { printf '\033[1m==> %s\033[0m\n' "$*"; }
die()  { printf '\033[31merror: %s\033[0m\n' "$*" >&2; exit 1; }

[ -f "$VM/output/options" ] || die "$VM is not a built image (run image/build-image.sh first)"
. "$VM/output/options"
case "$OPT_ARCH" in
  x86_64) QARCH=x86_64 ;;
  aarch64le) QARCH=aarch64le ;;
  *) die "unsupported arch $OPT_ARCH" ;;
esac
MKFS="${QNX_TARGET:-$HOME/qnx800/target/qnx}/$QARCH/sbin/mkqnx6fs"
[ -f "$MKFS" ] || die "no $MKFS (QNX SDP 8.0 target files)"

pidf="$VM/output/qemu.pid"
running() { [ -f "$pidf" ] && ps -p "$(cat "$pidf")" -o comm= 2>/dev/null | grep -q qemu; }
running && die "a VM booted from $VM is running (pid $(cat "$pidf")); stop it first"
if [ -e "$DISK" ] && [ $FORCE != 1 ]; then
  die "$DISK already exists (it holds the evidence). Use --force to delete it and format a new one."
fi

wait_ssh() {
  local i
  for i in $(seq 1 90); do
    "$T" ssh true 2>/dev/null && return 0
    sleep 2
  done
  return 1
}

# 1. raw image with a marker in sector 0 (mkqnx6fs overwrites it)
MARK="AMBER-EDR-PROVISION-$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')"
say "Writing $DISK (raw, $SIZE MiB)"
rm -f "$DISK.tmp"
dd if=/dev/zero of="$DISK.tmp" bs=1048576 count="$SIZE" 2>/dev/null
printf '%s' "$MARK" | dd of="$DISK.tmp" conv=notrunc 2>/dev/null
mv -f "$DISK.tmp" "$DISK"

# 2. boot with the blank disk attached
say "Booting $VM to format the disk"
"$ROOT/host/qemu/run.sh" "$VM"
wait_ssh || die "the target did not answer on ssh"

# 3. format on the target, after checking it is our disk
say "Formatting /dev/hd1 on the target (mkqnx6fs -I crc32 -R 0750:60:60)"
"$T" push "$MKFS" /tmp/amber-mkqnx6fs >/dev/null
"$T" ssh "set -e
  dd if=/dev/hd1 bs=512 count=1 2>/dev/null | grep -q '$MARK' ||
    { echo 'error: /dev/hd1 is not the new evidence disk (marker not found); nothing formatted' >&2; rm -f /tmp/amber-mkqnx6fs; exit 1; }
  if mount | grep -q '^/dev/hd1 '; then echo 'error: /dev/hd1 is mounted' >&2; exit 1; fi
  chmod 700 /tmp/amber-mkqnx6fs
  /tmp/amber-mkqnx6fs -q -I crc32 -R 0750:60:60 -v amber-edr /dev/hd1
  rm -f /tmp/amber-mkqnx6fs
  chkqnx6fs /dev/hd1"

# 4. boot again: the image mounts it
say "Restarting the VM"
kill "$(cat "$pidf")"
for _ in $(seq 1 50); do running || break; sleep 0.2; done
running && die "QEMU did not stop"
"$ROOT/host/qemu/run.sh" "$VM"
wait_ssh || die "the target did not answer on ssh after the restart"
for _ in $(seq 1 30); do
  "$T" ssh 'pidin -p edr-recorder 2>/dev/null | grep -q edr-recorder' && break
  sleep 2
done
"$T" ssh '/system/bin/amber-edr-check && df -g /data/edr | sed -n "1p;/Type/p;/Option/p" && ls -ld /data/edr && pidin -p edr-recorder | grep -q edr-recorder' ||
  die "the evidence disk did not mount, or the recorder is not running (see $VM/output/console.log)"
grep 'amber-edr-disk:' "$VM/output/console.log" || true
say "Evidence disk ready: $DISK (VM running)"
