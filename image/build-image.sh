#!/usr/bin/env bash
# Amber - build the QNX 8.0 QEMU target image with mkqnximage.
#
#   image/build-image.sh [vm-dir]          (default vm-dir: build/vm)
#
# What it does (idempotent; safe to re-run):
#   1. builds Amber for the target in the docker/ container (docker/build.sh).
#      vehicle-sim, edr-recorder and edr-verify are required; edr-mgr,
#      decoy-infotainment and edr-ctl are optional and skipped with a warning if they do
#      not build yet.
#   2. stages image/ into <vm-dir>/local/: snippets/* and policy/amber.pol,
#      plus a generated snippet that says which binaries exist and where.
#   3. lints the policy with secpolcompile, then runs mkqnximage --build
#      inside the container (with LC_ALL=C: mkqnximage orders snippets by
#      glob, and a UTF-8 collation puts SLM before secpolpush).
#   4. checks the generated build files (boot order, components, config).
#
# Evidence disk: /data/edr is NOT on the mkqnximage vmdk. It is a second,
# raw disk, <vm-dir>/edr-raw.img (/dev/hd1 on the target, attached by
# host/qemu/run.sh with format=raw,cache=directsync,aio=threads), formatted
# once with mkqnx6fs -I crc32 by host/qemu/provision-edr-disk.sh. The image
# mounts it at boot (SLM component amber-edr-disk, before amber-verify and the
# recorder) with  mount -t qnx6 -o sync=mandatory,icheck=enable /dev/hd1
# /data/edr. It never formats it; if the check or the mount fails, the console
# says so and the recorder refuses to start. This script does not touch the
# evidence disk, so a rebuild keeps the records.
#
# Boot the result with:  host/qemu/run.sh <vm-dir>   (one VM at a time)
# First build only:      host/qemu/provision-edr-disk.sh <vm-dir>
#
# Environment knobs (default in brackets):
#   PROFILE=open|hardened            [open]   hardened: QTD-signed read-only
#                                    /system mounted trusted, pathtrust
#                                    (procnto -qt), the recorder public key
#                                    pinned in /system/etc/amber/pubkey, the
#                                    decoy's flood round. Never in build/vm:
#                                    use its own vm-dir (build/vm-hardened)
#                                    and evidence disk. See docs/security.md.
#   SECPOL=open|develop|secure|no   [open]   see image/README.md
#   SLM=yes|no                       [yes]    no: start from post_startup.sh
#   POLICY=<file>                    [image/policy/amber.pol]
#                                    (secure needs a COMPLETE policy, e.g.
#                                    amber.pol + /dev/secpolgenerate/policy)
#   ARCH=x86_64|aarch64le            [x86_64]
#   DATA_SIZE=<MiB>                  [mkqnximage default, 60]
#   SKIP_COMPILE=1                   use the binaries already in build/<arch>
#   LEARNED=<file>                   [secure: image/policy/platform-learned.pol]
#                                    platform rules learned by secpolgenerate on
#                                    an open image of the same profile, appended
#                                    to POLICY (a secure image needs both)
#   PUBKEY=<file>                    [hardened: <vm-dir>/local/misc_files/amber_pubkey]
#                                    the recorder's 32-byte public key, read
#                                    once from /data/edr/pubkey after the
#                                    evidence disk was provisioned; pinned in
#                                    /system/etc/amber/pubkey when it exists
#   MKQNXIMAGE_ARGS="..."            extra mkqnximage options
#   AMBER_CONTAINER=<name>           [amber-qnx-build]
#
# Rebuilding wipes the image's /data partition (but not the evidence disk).
#
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VM="${1:-$ROOT/build/vm}"
mkdir -p "$VM"
VM="$(cd "$VM" && pwd)"

PROFILE="${PROFILE:-open}"
SECPOL="${SECPOL:-open}"
SLM="${SLM:-yes}"
ARCH="${ARCH:-x86_64}"
POLICY="${POLICY:-$ROOT/image/policy/amber.pol}"
CONTAINER="${AMBER_CONTAINER:-amber-qnx-build}"
KEY="$HOME/.ssh/amber_qnx_ed25519.pub"
OUT="build/$ARCH"

say()  { printf '\033[1m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[33mwarning: %s\033[0m\n' "$*" >&2; }
die()  { printf '\033[31merror: %s\033[0m\n' "$*" >&2; exit 1; }

case "$PROFILE" in open|hardened) ;; *) die "PROFILE must be open or hardened";; esac
case "$SECPOL" in open|develop|secure|no) ;; *) die "SECPOL must be open, develop, secure or no";; esac
[ "$PROFILE" = hardened ] && [ "$VM" = "$ROOT/build/vm" ] &&
    die "PROFILE=hardened never builds into build/vm: give it its own vm-dir (build/vm-hardened)"
LEARNED="${LEARNED:-}"
if [ "$SECPOL" = secure ] && [ -z "$LEARNED" ] && [ -f "$ROOT/image/policy/platform-learned.pol" ]; then
    LEARNED="$ROOT/image/policy/platform-learned.pol"
fi
[ -z "$LEARNED" ] || [ -f "$LEARNED" ] || die "no learned policy file: $LEARNED"
PUBKEY="${PUBKEY:-}"
[ "$PROFILE" = hardened ] && [ -z "$PUBKEY" ] && PUBKEY="$VM/local/misc_files/amber_pubkey"
if [ -n "$PUBKEY" ] && [ -f "$PUBKEY" ]; then
    [ "$(wc -c < "$PUBKEY" | tr -d ' ')" = 32 ] || die "$PUBKEY is not a 32-byte public key"
    PUBKEY="$(cd "$(dirname "$PUBKEY")" && pwd)/$(basename "$PUBKEY")"
else
    PUBKEY=""
fi
case "$SLM" in yes|no) ;; *) die "SLM must be yes or no";; esac
case "$VM" in "$HOME"/*) ;; *) die "vm-dir must be under \$HOME (the container only mounts \$HOME)";; esac
[ -f "$POLICY" ] || die "no policy file: $POLICY"
POLICY="$(cd "$(dirname "$POLICY")" && pwd)/$(basename "$POLICY")"
docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null | grep -q true ||
    die "container $CONTAINER is not running (start it with docker/container.sh)"

# in_container <dir> <command>: run a command with the SDP environment
in_container() {
    docker exec "$CONTAINER" bash -c "source \"\$HOME/qnx800/qnxsdp-env.sh\" >/dev/null && cd '$1' && $2"
}

# ---------------------------------------------------------------- 1. build
HAVE_MGR=0 HAVE_DECOY=0 HAVE_CTL=0
if [ "${SKIP_COMPILE:-0}" != 1 ]; then
    say "Building Amber for $ARCH"
    "$ROOT/docker/build.sh" "ARCH=$ARCH" "$OUT/vehicle-sim" "$OUT/edr-recorder" "$OUT/edr-verify"
fi
for p in vehicle-sim edr-recorder edr-verify; do
    [ -x "$ROOT/$OUT/$p" ] || die "missing $OUT/$p"
done
for p in edr-mgr decoy-infotainment edr-ctl; do
    ok=0
    if [ "${SKIP_COMPILE:-0}" = 1 ]; then
        [ -x "$ROOT/$OUT/$p" ] && ok=1
    elif [ -d "$ROOT/src/$p" ] && "$ROOT/docker/build.sh" "ARCH=$ARCH" "$OUT/$p"; then
        ok=1
    fi
    if [ $ok = 1 ]; then
        case $p in edr-mgr) HAVE_MGR=1;; decoy-infotainment) HAVE_DECOY=1;; edr-ctl) HAVE_CTL=1;; esac
    else
        warn "$p is not built yet: leaving it out of the image"
    fi
done

# --------------------------------------------------------------- 2. stage
pidf="$VM/output/qemu.pid"
if [ -f "$pidf" ]; then
    pid="$(cat "$pidf")"
    if ps -p "$pid" -o comm= 2>/dev/null | grep -q qemu; then
        die "a VM booted from $VM is running (pid $pid); stop it first: kill $pid"
    fi
    # Stale (host) pid file: mkqnximage would 'kill' that pid inside the container.
    rm -f "$pidf"
fi

say "Staging image/ into $VM/local"
mkdir -p "$VM/local/snippets" "$VM/local/policy"
rm -f "$VM/local/snippets/"*.amber "$VM/local/snippets/definitions.zz_amber_build"
cp "$ROOT/image/snippets/"* "$VM/local/snippets/"
if [ -n "$LEARNED" ]; then
    # base policy first, then the platform rules secpolgenerate learned
    { cat "$POLICY"; echo; echo "# ===== learned: $(basename "$LEARNED") ====="; cat "$LEARNED"; } \
        > "$VM/local/policy/amber.pol"
else
    cp "$POLICY" "$VM/local/policy/amber.pol"
fi
if [ "$PROFILE" = hardened ]; then
    # QTD signing key pair for /system. mkqnximage's opt_qtd only generates
    # one when it is missing; make it here with the host's openssl so the
    # private key never depends on the container. It stays in build/ (git
    # ignores build/): never commit it.
    MF="$VM/local/misc_files"
    mkdir -p "$MF"
    if [ ! -s "$MF/qtd_private_key.pem" ] || [ ! -s "$MF/qtd_public_key.pem" ]; then
        OSSL="$(command -v openssl || true)"
        [ -x /opt/homebrew/bin/openssl ] && OSSL=/opt/homebrew/bin/openssl
        [ -n "$OSSL" ] || die "PROFILE=hardened needs openssl on the host to make the QTD key"
        say "Generating the QTD signing key (Ed448) in $MF"
        (umask 077 && "$OSSL" genpkey -algorithm ed448 -outform PEM -out "$MF/qtd_private_key.pem")
        "$OSSL" pkey -in "$MF/qtd_private_key.pem" -pubout -out "$MF/qtd_public_key.pem"
    fi
    chmod 600 "$MF/qtd_private_key.pem"
    [ -n "$PUBKEY" ] || warn "no recorder public key ($VM/local/misc_files/amber_pubkey): /system/etc/amber/pubkey is not pinned in this build"
fi
{
    echo "#define __AMBER_HOST_BIN__ $ROOT/$OUT"
    [ $HAVE_MGR = 1 ] && echo "#define __AMBER_HAVE_EDR_MGR__"
    [ $HAVE_DECOY = 1 ] && echo "#define __AMBER_HAVE_DECOY__"
    [ $HAVE_CTL = 1 ] && echo "#define __AMBER_HAVE_EDR_CTL__"
    if [ "$PROFILE" = hardened ]; then
        echo "#define __AMBER_HARDENED__"
        echo "#define __AMBER_DECOY_ARGS__ -C 0 -f 200 -S"
    else
        echo "#define __AMBER_DECOY_ARGS__ -C 0"
    fi
    if [ -n "$PUBKEY" ]; then
        echo "#define __AMBER_PINNED_KEY__ $PUBKEY"
        echo "#define __AMBER_MGR_KEY_ARGS__ -k __AMBER_PINNED_KEY_PATH__"
    else
        echo "#define __AMBER_MGR_KEY_ARGS__"
    fi
} > "$VM/local/snippets/definitions.zz_amber_build"
# Snippets removed or renamed in image/snippets would otherwise linger here.
rm -f "$VM/output/option_files/"*amber* 2>/dev/null || true

POLARG=none
if [ "$SECPOL" != no ]; then
    say "Linting the security policy"
    in_container "$VM/local/policy" "secpolcompile -o amber.lint.bin amber.pol && rm -f amber.lint.bin" ||
        die "policy does not compile: $POLICY"
    POLARG="$VM/local/policy/amber.pol"
    [ "$SECPOL" = secure ] && [ -z "$LEARNED" ] && [ "$POLICY" = "$ROOT/image/policy/amber.pol" ] &&
        warn "SECPOL=secure with the base policy only: the image will not boot (see image/README.md)"
fi

# --------------------------------------------------------------- 3. build
IDENT=none
if [ -f "$KEY" ]; then IDENT="$KEY"; else warn "no $KEY: image has no ssh key login"; fi
ARGS=(--type=qemu "--arch=$ARCH" --hostname=amber "--ssh-ident=$IDENT"
      "--secpol=$SECPOL" "--policy=$POLARG" "--slm=$SLM" --noprompt)
[ -n "${DATA_SIZE:-}" ] && ARGS+=("--data-size=$DATA_SIZE")
[ "$PROFILE" = hardened ] && ARGS+=(--qtd=yes --pathtrust=yes)
# shellcheck disable=SC2206
[ -n "${MKQNXIMAGE_ARGS:-}" ] && ARGS+=(${MKQNXIMAGE_ARGS})
ARGS+=(--build)

say "mkqnximage ${ARGS[*]}"
in_container "$VM" "LC_ALL=C mkqnximage $(printf '%q ' "${ARGS[@]}")"

# --------------------------------------------------------------- 4. check
say "Checking the generated image"
B="$VM/output/build"
fail=0
check() { if eval "$2"; then echo "  ok   $1"; else echo "  FAIL $1"; fail=1; fi; }
check "disk image built"            "[ -s '$VM/output/disk-qemu.vmdk' ]"
check "Amber binaries in /system"    "grep -q 'bin/edr-recorder=$ROOT/$OUT/edr-recorder' '$B/system.build'"
# /data/edr must not exist on the vmdk: it is only the evidence disk's mount point
check "/data/edr is not on the /data partition" "! grep -q '\] *edr\$' '$B/data.build'"
check "evidence disk scripts in /system" \
    "grep -q 'bin/amber-edr-mount' '$B/system.build' && grep -q 'bin/amber-recorder-start' '$B/system.build'"
check "service accounts in passwd"   "grep -q '^edr:x:60:60:' '$B/passwd'"
if [ "$SLM" = yes ]; then
    check "SLM starts amber-recorder" "grep -q 'name=\"amber-recorder\"' '$B/slm.cfg'"
    # the evidence disk is mounted before amber-verify and the recorder touch /data/edr
    check "SLM mounts the evidence disk first" \
        "awk '/name=\"amber-edr-disk\"/{c=1} c && /amber-edr-mount/{m=1} /name=\"amber-verify\"/{v=1} v && /<SLM:depend[^>]*>amber-edr-disk</{d=1} END{exit !(m && d)}' '$B/slm.cfg'"
    check "SLM starts the recorder through amber-recorder-start" "grep -q 'amber-recorder-start' '$B/slm.cfg'"
    [ $HAVE_MGR = 1 ] && check "SLM starts amber-edr-mgr" "grep -q 'name=\"amber-edr-mgr\"' '$B/slm.cfg'"
    [ $HAVE_DECOY = 1 ] && check "SLM starts amber-decoy" "grep -q 'name=\"amber-decoy\"' '$B/slm.cfg'"
    # same-core hog test: the recorder and the decoy are both pinned to CPU 0
    for c in amber-recorder amber-decoy; do
        [ $c = amber-decoy ] && [ $HAVE_DECOY != 1 ] && continue
        check "SLM pins $c to CPU 0" \
            "awk '/name=\"$c\"/{c=1} c && /<SLM:runmask>0x1</{f=1} c && /<\/SLM:component>/{c=0} END{exit !f}' '$B/slm.cfg'"
    done
else
    check "post_startup.sh mounts the evidence disk" "grep -q amber-edr-mount '$B/post_startup.sh'"
    check "post_startup.sh starts edr-recorder" "grep -q amber-recorder-start '$B/post_startup.sh'"
fi
if [ "$SECPOL" != no ]; then
    check "policy compiled" "[ -s '$B/secpol.bin' ]"
    # secpolpush must run before SLM/startup.sh starts anything typed
    check "secpolpush runs before slm/startup.sh" \
        "awk '/secpolpush/{if(!p)p=NR} /slm -V|startup.sh/{if(!s)s=NR} END{exit !(p && s && p<s)}' '$B/ifs.build'"
fi
if [ "$SECPOL" = open ] || [ "$SECPOL" = develop ]; then
    # data.build keeps the first entry for a path: ours must be root-only
    check "/data/var/secpol is root-only (0755)" \
        "awk '/^\\[[^]]*\\] *var\\/secpol\$/{if(!n++)f=(\$0 ~ /dperms=0755/)} END{exit !f}' '$B/data.build'"
    check "secpolgenerate config is root-only (0644)" \
        "awk '/^\\[[^]]*\\] *var\\/secpol\\/config/{if(!n++)f=(\$0 ~ /perms=0644/)} END{exit !f}' '$B/data.build'"
    for t in sim_t edr_t edr_run_t edrmgr_t edrmgr_run_t infot_t investigator_t edrmaint_t; do
        check "secpolgenerate config restricts $t" \
            "awk '/^\\[[^]]*\\] *var\\/secpol\\/config/{n++} n==1 && /^type $t restricted/{f=1} END{exit !f}' '$B/data.build'"
    done
fi
if [ "$SECPOL" = secure ]; then
    check "policy in the IFS (secure mode)" "grep -q 'secpol.bin=' '$B/ifs.build'"
    check "no secpolgenerate in secure mode" "! grep -q 'secpolgenerate' '$B/ifs.build'"
fi
if [ "$PROFILE" = hardened ]; then
    check "QTD: /system is a signed QTD container (partition type 185)" \
        "grep -q '^OPT_QTD=.yes' '$VM/output/options' && grep -q '__SYS_PART_TYPE__ 185' '$VM/output/inc/diskoptions.inc'"
    check "QTD: public key and fs-qtd.so in the IFS" \
        "grep -q 'qtd_public_key.pem=' '$B/ifs.build' && grep -q 'fs-qtd.so' '$B/ifs.build'"
    check "pathtrust: procnto -qt" "grep -q '^OPT_PATHTRUST=.yes' '$VM/output/options' && grep -q 'procnto[^ ]* .*-qt' '$B/ifs.build'"
    check "pathtrust: /system mounted trusted" "grep -q -- '-o trusted' '$B/mount_fs.sh'"
    if [ -n "$PUBKEY" ]; then
        check "recorder key pinned in /system/etc/amber/pubkey" "grep -q 'etc/amber/pubkey=$PUBKEY' '$B/system.build'"
    fi
fi
[ $fail = 0 ] || die "image checks failed"

echo
say "Image ready: $VM (PROFILE=$PROFILE SECPOL=$SECPOL SLM=$SLM edr-mgr=$HAVE_MGR decoy=$HAVE_DECOY edr-ctl=$HAVE_CTL)"
if [ ! -f "$VM/edr-raw.img" ]; then
    echo "    evidence disk: none yet. Create and format it once (boots the VM):"
    echo "           host/qemu/provision-edr-disk.sh $VM"
else
    echo "    evidence disk: $VM/edr-raw.img (kept; not formatted by this script)"
fi
echo "    boot:  host/qemu/run.sh $VM      (kill any other running QEMU first)"
echo "    shell: host/qemu/target.sh ssh"
