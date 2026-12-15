# Devpost "Build and run instructions": paste-ready

> Paste everything below the line into the Devpost field. Commands are the README's ("Build and run"); every script named here exists on `main`.

---

**QNX version:** QNX SDP 8.0 (QNX OS 8.0), installed with the QNX Software Center (free non-commercial licence works).
**Target:** QEMU x86_64. Images are built with `mkqnximage`: an open image (`build/vm`) and a hardened image (`build/vm-hardened`: QTD-signed read-only `/system`, pathtrust, secpol in secure mode), which the demo video uses.
**Toolchain:** `qcc` from SDP 8.0 (gcc 12.2.0, `gcc_ntox86_64`), run in an x86_64 Linux Docker container (works on macOS and Linux hosts).

Full steps: https://github.com/luvudeshi/amber-qnx#build-and-run

**Prerequisites:** QNX SDP 8.0 in `~/qnx800` (or let `docker/qnx-setup.sh` install it), Docker able to run `linux/amd64`, `qemu-system-x86_64`, Node.js 18+, Python 3, an ssh key (`ssh-keygen -t ed25519 -N '' -f ~/.ssh/amber_qnx_ed25519`). Optional: Ollama with `qwen2.5:3b` for the AI write-up. Clone the repo inside your home folder (the container mounts it at the same path).

**Build and boot (open image):**

```bash
docker/container.sh                            # build the container
docker/qnx-setup.sh                            # one time: install SDP 8.0 (skip if you have it)
docker/build.sh ARCH=x86_64                    # build Amber with qcc
image/build-image.sh                           # build the QNX image (build/vm) with mkqnximage
host/qemu/provision-edr-disk.sh build/vm       # one time: format the Power-Safe evidence disk; leaves the VM running
host/qemu/target.sh ssh 'cat /dev/edr/list'    # root shell on the target over ssh (127.0.0.1:2222)
node host/server.mjs                           # dashboard at http://127.0.0.1:8563/
```

The serial console (`build/vm/output/console.log`) should show `amber-verify: PASS` and `edr-recorder: armed`. In the dashboard, start the "Frontal crash" scenario: the record is sealed, appears on the shelf verified, and "Reconstruct with AI" explains it. To boot it again later: `host/qemu/run.sh build/vm`. `host/demo.sh` checks the VM, dashboard, records and AI model and marks anything to fix.

**Hardened image** (two passes, so the recorder's public key gets pinned into the signed `/system`):

```bash
PROFILE=hardened SECPOL=open image/build-image.sh build/vm-hardened
host/qemu/provision-edr-disk.sh build/vm-hardened
host/qemu/target.sh ssh 'cat /data/edr/pubkey' > build/vm-hardened/local/misc_files/amber_pubkey
kill "$(cat build/vm-hardened/output/qemu.pid)"
PROFILE=hardened SECPOL=secure image/build-image.sh build/vm-hardened
host/qemu/run.sh build/vm-hardened
```

Run one VM at a time (both use ports 2222 and 5555).

**Tests and the power-cut campaign:** `make check` runs the host tests (with sanitizers and a fuzz pass). `host/qemu/campaign.sh -n 50 --provision` runs a power-cut campaign on the VM (it wipes the evidence disk first).

**No QNX licence?** `make demo` runs the same recorder code with the dashboard on macOS or Linux, and `host/doctor.sh` checks your setup.
