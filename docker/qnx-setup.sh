#!/bin/bash
# One-time QNX SDP 8.0 setup for macOS, run from a terminal on the Mac.
#
# QNX Software Center has no macOS build for SDP 8.0, so this script runs the
# Linux QNX Software Center inside the x86_64 build container (Rosetta) and
# installs SDP 8.0 to ~/qnx800 on your Mac (the container sees the same path).
#
# It asks for your myQNX password once (hidden). The password is only written
# to a private 0600 file that QSC reads via @options_file (so it is never on a
# command line or in QSC's log) and the file is deleted when the script ends.
#
#   docker/qnx-setup.sh                  full setup
#   docker/qnx-setup.sh install PKG,...  install extra packages into ~/qnx800
#
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail

CONTAINER=amber-qnx-build
QSC_URL="https://www.qnx.com/download/download/79441/qnx-setup-2.0.4-202501021438-linux.run"
QSC_MD5="bca161a97ab3e14189cf8e7c8227fb7d"
DL_DIR="$HOME/qnx-installers"
QSC_PARENT="$HOME/qnxinstall"
QSC_CLT="$QSC_PARENT/qnxsoftwarecenter/qnxsoftwarecenter_clt"
SDP="$HOME/qnx800"

docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null | grep -q true || {
    echo "Build container not running; starting it (docker/container.sh)..."
    "$(dirname "$0")/container.sh"
}

# ---- credentials (hidden) -------------------------------------------------
SECRETS="$(mktemp -d "$HOME/.amber-qsc.XXXXXX")"
chmod 700 "$SECRETS"
cleanup() { rm -rf "$SECRETS"; }
trap cleanup EXIT INT TERM

read -r -p "myQNX email: " QNX_USER
read -r -s -p "myQNX password (hidden): " QNX_PASS; echo
printf '%s' "$QNX_PASS" > "$SECRETS/pw"
{
    printf -- '-myqnx.user=%s\n' "$QNX_USER"
    printf -- '-myqnx.password=%s\n' "$QNX_PASS"
} > "$SECRETS/qsc.opts"
unset QNX_PASS
chmod 600 "$SECRETS"/*

clt() {  # run qnxsoftwarecenter_clt in the container with the credentials file
    docker exec -i "$CONTAINER" "$QSC_CLT" "@$SECRETS/qsc.opts" "$@"
}

if [ "${1:-}" = "install" ]; then
    clt -destination "$SDP" -installPackage "$2"
    exit 0
fi

# ---- 1. download QSC (Linux) with your myQNX session ---------------------
mkdir -p "$DL_DIR"
INSTALLER="$DL_DIR/$(basename "$QSC_URL")"
if [ "$(md5 -q "$INSTALLER" 2>/dev/null)" != "$QSC_MD5" ]; then
    echo "Logging in to myQNX and downloading QNX Software Center (100 MB)..."
    curl -sS -o /dev/null --cookie-jar "$SECRETS/cookies" \
         --form-string "userlogin=$QNX_USER" --form "password=<$SECRETS/pw" \
         https://www.qnx.com/account/login.html
    curl -fL --progress-bar --cookie "$SECRETS/cookies" -o "$INSTALLER" "$QSC_URL"
fi
GOT="$(md5 -q "$INSTALLER")"
if [ "$GOT" != "$QSC_MD5" ]; then
    echo "Checksum mismatch for $INSTALLER (got $GOT, want $QSC_MD5)."
    echo "If the file is an HTML page, the myQNX login failed: check email/password."
    exit 1
fi
echo "Installer verified (MD5 $GOT)."

# ---- 2. install QSC inside the container ---------------------------------
if [ ! -x "$QSC_CLT" ]; then
    chmod +x "$INSTALLER"
    docker exec -i "$CONTAINER" "$INSTALLER" \
        force-override disable-auto-start agree-to-license-terms "$QSC_PARENT"
fi
docker exec -i "$CONTAINER" test -x "$QSC_CLT" || { echo "QSC install failed"; exit 1; }
echo "QNX Software Center installed at $QSC_PARENT/qnxsoftwarecenter"

# ---- 3. licence ------------------------------------------------------------
echo "Syncing and activating your QNX licence..."
clt -syncLicenseKeys -activateAll -listLicenseKeys

# ---- 4. SDP 8.0 ------------------------------------------------------------
if [ ! -f "$SDP/qnxsdp-env.sh" ]; then
    echo "Installing QNX SDP 8.0 to $SDP (several GB; this takes a while)..."
    clt -mirror
    clt -installBaseline com.qnx.qnx800 -destination "$SDP" 2>&1 | tee "$DL_DIR/sdp-install.log"
    if grep -qE "No space left on device|^!ENTRY [^ ]+ 4 " "$DL_DIR/sdp-install.log" \
       || [ ! -x "$SDP/host/linux/x86_64/usr/bin/qcc" ]; then
        echo
        echo "SDP 8.0 install FAILED (see $DL_DIR/sdp-install.log)."
        echo "Free disk space if needed, delete $SDP, and run this script again."
        exit 1
    fi
fi

# ---- 5. record what else is available (for picking BSP/QEMU packages) ----
clt -destination "$SDP" -listAccessible > "$HOME/qnx-installers/accessible-packages.txt" 2>&1 || true
clt -destination "$SDP" -listInstalled  > "$HOME/qnx-installers/installed-packages.txt" 2>&1 || true

echo
echo "Done. SDP 8.0 is at $SDP"
echo "Package lists saved in $DL_DIR (accessible-packages.txt, installed-packages.txt)."
