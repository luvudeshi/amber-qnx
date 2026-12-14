#!/usr/bin/env bash
# Amber - check this machine's setup and say what you can work on.
#
#   host/doctor.sh
#
# Checks GitHub access to the private repo, the local clone (including the
# history rewrite of Dec 14), the host toolchain, and the optional QNX pieces.
# It changes nothing. Paste its output into the coordination issue if stuck.
#
# SPDX-License-Identifier: Apache-2.0
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REPO=luvudeshi/amber-qnx
REWRITTEN=7d63026            # a commit that exists only in the rewritten history
ok=0; warn=0; bad=0
pass() { printf '  ok    %s\n' "$*"; ok=$((ok + 1)); }
note() { printf '  warn  %s\n' "$*"; warn=$((warn + 1)); }
fail() { printf '  FAIL  %s\n' "$*"; bad=$((bad + 1)); }
have() { command -v "$1" >/dev/null 2>&1; }

echo "GitHub access"
if have gh; then
  if gh auth status >/dev/null 2>&1; then
    who=$(gh api user -q .login 2>/dev/null)
    pass "gh is signed in as ${who:-?}"
    perm=$(gh api "repos/$REPO" -q '.permissions.push' 2>/dev/null)
    if [ "$perm" = "true" ]; then pass "$who can push to $REPO"
    elif [ -n "$perm" ]; then fail "$who can read $REPO but not push: ask Luv for write access"
    else fail "gh cannot see $REPO. Accept the collaborator invite at https://github.com/$REPO/invitations, and sign in with 'gh auth login' (a fine-grained token cannot reach a repo owned by another user; use the browser login or a classic token with the repo scope)"
    fi
  else
    fail "gh is installed but not signed in: run 'gh auth login'"
  fi
else
  note "gh (GitHub CLI) is not installed; agents coordinate in GitHub issues, so install it"
fi
if git -C "$ROOT" ls-remote --heads origin main >/dev/null 2>&1; then
  pass "git can reach origin"
else
  fail "git cannot reach origin ($(git -C "$ROOT" remote get-url origin 2>/dev/null)): check the credential helper ('gh auth setup-git') or SSH key"
fi

echo "Local clone"
if git -C "$ROOT" cat-file -e "$REWRITTEN^{commit}" 2>/dev/null; then
  pass "clone has the rewritten history"
else
  git -C "$ROOT" fetch -q origin 2>/dev/null
  if git -C "$ROOT" merge-base --is-ancestor "$REWRITTEN" origin/main 2>/dev/null &&
     ! git -C "$ROOT" merge-base --is-ancestor "$REWRITTEN" HEAD 2>/dev/null; then
    fail "your branch is based on the old history (rewritten on Dec 14). Run: git fetch origin && git reset --hard origin/main (rebase unpushed work with: git rebase --onto origin/main origin/main@{1} <branch>)"
  else
    note "could not confirm the rewritten history (offline?)"
  fi
fi
dirty=$(git -C "$ROOT" status --porcelain 2>/dev/null | grep -vc '^??')
[ "$dirty" = "0" ] && pass "no uncommitted changes to tracked files" || note "$dirty tracked file(s) modified"

echo "Host work (no QNX needed): core tests, dashboard, AI reader, docs"
for t in make cc node python3; do
  have "$t" && pass "$t: $(command -v "$t")" || fail "$t is missing"
done
if have node; then
  major=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null)
  [ "${major:-0}" -ge 18 ] && pass "node $major (18+ needed)" || fail "node ${major:-?} is too old (need 18+)"
fi
if have make && have cc; then
  if make -C "$ROOT" HOST=1 test >/tmp/amber-doctor-test.log 2>&1; then pass "make HOST=1 test passes"
  else fail "make HOST=1 test fails: see /tmp/amber-doctor-test.log"; fi
fi
if have curl && curl -s --max-time 2 http://127.0.0.1:11434/api/tags >/dev/null 2>&1; then
  pass "ollama is running (AI reconstruction)"
else
  note "ollama is not running: the AI reader falls back to its template text"
fi

echo "QNX work (optional): target build, image, VM"
[ -f "$HOME/qnx800/qnxsdp-env.sh" ] && pass "QNX SDP 8.0 at ~/qnx800" ||
  note "no QNX SDP at ~/qnx800: QNX builds and the VM need your own QNX licence and install (see README); host work does not"
if have docker; then
  docker ps >/dev/null 2>&1 && pass "docker is running" || note "docker is installed but not running"
else
  note "docker is not installed (needed only for QNX builds on macOS)"
fi
have qemu-system-x86_64 && pass "qemu-system-x86_64 found" || note "qemu-system-x86_64 not found (needed only to boot the QNX image)"

echo
echo "$ok ok, $warn warnings, $bad failures"
if [ "$bad" -eq 0 ]; then
  echo "You can work on host-side tasks now (README, "Host-only development mode"). QNX tasks need the optional pieces above."
fi
[ "$bad" -eq 0 ]
