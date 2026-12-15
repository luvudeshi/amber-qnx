# Devpost "main technology requirement": paste-ready

> Video timestamps match the current cut (`amber-video/amber-demo.mp4`, 2:59.1). Re-check them if the video is re-cut.

---

Amber runs on QNX 8.0. Every Amber program on the target is a QNX process built with the SDP 8.0 toolchain, inside a QEMU x86_64 image we build with `mkqnximage`. The demo video is filmed on that VM: the terminal shots are real output from the QNX target. Repo: https://github.com/luvudeshi/amber-qnx (full evidence table: `docs/qnx-evidence.md`).

**QNX products and features we used, and where to look:**

- **QNX SDP 8.0, installed through QNX Everywhere** (free non-commercial licence). It provides the target OS, headers, libraries and tools. Video 0:19: `uname -a` on the target prints QNX 8.0.0 x86_64.
- **qcc** (SDP 8.0, gcc 12.2.0, `gcc_ntox86_64`) compiles all six target programs: `vehicle-sim`, `edr-recorder`, `edr-mgr`, `edr-verify`, `edr-ctl` and `decoy-infotainment`. See `docker/build.sh` and the `Makefile` (`ARCH=x86_64`).
- **mkqnximage** (which drives `mkifs` and the filesystem builders) builds the boot image from our own snippets. See `image/build-image.sh` and `image/snippets/` (`ifs_files`, `system_files`, `data_files`, `post_start`, `slm`). It also runs `secpolcompile` on our policy every build.
- **Neutrino message passing: timer pulses.** The recorder blocks on a private channel and is woken every tick by a QNX timer pulse: `ChannelCreate(_NTO_CHF_PRIVATE)`, `timer_create()` and `MsgReceivePulse()` in `src/common/platform.c` (`plat_ticker_start()`, `plat_ticker_wait()`). Video 0:39 (the on-screen chip "QNX timer pulse → MsgReceivePulse → edr-recorder").
- **Resource manager.** The evidence is served only through our own read-only resource manager, `/dev/edr`, with typed `devctl` commands (`DCMD_EDR_INFO`, `DCMD_EDR_ERASE`). See `src/edr-mgr/main.c`: `edr_open()`, `edr_read()`, `edr_devctl()`, registered with `secpol_resmgr_attach()`. Video 0:30: `ls /dev/edr` and `cat /dev/edr/list` on the target.
- **Security policy (secpol).** It uses one type per program and a custom class, `edr { read export erase }`, that `/dev/edr` checks on every request with `secpol_check_permission()` (`src/edr-mgr/main.c`: `check_perm()`). Privilege drops use `derive_type` plus `secpol_transition_type()` (the recorder goes from `edr_t` to `edr_run_t`). Policy file: `image/policy/amber.pol`. Video 0:30: the infotainment type is refused. Video 2:09–2:15: root's `edr-ctl erase 1` gets "Operation not permitted", and the log shows `DENIED erase 1: no edr:erase (... user_root_t)`. Video 2:15: the policy file itself.
- **QNX Trusted Disk (QTD) and pathtrust** (hardened image, `PROFILE=hardened` in `image/build-image.sh`). `/system`, holding every Amber program and the pinned public key, is signed at build time and mounted read-only and trusted. Pathtrust blocks code copied to `/data`. Video 1:37: the boot check verifies every record "against the key in /system/etc/amber/pubkey". Video 1:58: the tamper wall shows "Replace the recorder program" and "Run a copied payload" denied.
- **Real-time scheduling.** The recorder runs at `SCHED_FIFO` priority 63 with `mlockall` (`plat_rt_setup()` in `platform.c`). It is pinned to the same core as the attacker's CPU burner with an SLM runmask and `ThreadCtl(_NTO_TCTL_RUNMASK)` (`src/decoy-infotainment/main.c`: `burner()`). `ClockCycles()` gives each seal its on-time or late verdict. Video 0:19: `pidin` shows the recorder at `63f` as `edr_run_t`, and the decoy at `10r` as `infot_t`.
- **Power-Safe filesystem (qnx6).** Records live on their own `qnx6` disk, formatted with `mkqnx6fs` (`host/qemu/provision-edr-disk.sh`) and mounted `sync=mandatory,icheck=enable` (`image/snippets/system_files.amber`: `amber-edr-mount`). Commits use a temp file, `fsync`, `rename` and a directory `fsync` (`src/common/edr_store.c`: `edr_store_commit()`). Video 1:28–1:50: we kill the VM mid-crash, the boot check prints `amber-verify: PASS` / "full intact", and the record is on the shelf. Across 110 power cuts, 0 records were corrupt (`docs/evidence/plug-pull-*`).
- **SLM (System Launch and Monitor)** starts each component with its own user, secpol type and runmask, waits for the evidence disk and the boot check, and restarts what dies. See `image/snippets/slm.amber`.
- **slogger2** keeps the recorder's, edr-mgr's and the decoy's logs (including a separate, rate-limited buffer for denials). The dashboard's tamper wall is built from `slog2info -b decoy`. Video 1:58: 153 of 153 attempts denied, each tagged with the QNX mechanism that stopped it.

**What runs on the host, not the target:** the dashboard (`host/server.mjs`), the AI reader (`host/edr-reader/`) and the power-cut harness (`host/qemu/plug-pull.sh`). They talk to the QNX target over ssh and its telemetry port, and every record they show is verified on QNX by `edr-verify` first.

**Not used:** Momentics, the VS Code extension, the Sensor Framework, the DDK and QNX Ports.

---

## Short version

Amber runs on QNX 8.0 in a QEMU x86_64 VM; the terminal shots in the demo video are real output from that target. Repo: https://github.com/luvudeshi/amber-qnx (evidence table: `docs/qnx-evidence.md`).

- **QNX SDP 8.0 (QNX Everywhere licence) + qcc:** compiles the six target programs (`docker/build.sh`, `Makefile`). Video 0:19: `uname -a` shows QNX 8.0.
- **mkqnximage / mkifs:** builds the boot image from our snippets (`image/build-image.sh`, `image/snippets/`).
- **Neutrino message passing:** a QNX timer pulse wakes the recorder every tick (`src/common/platform.c`: `plat_ticker_wait()`, `MsgReceivePulse()`). Video 0:39.
- **Resource manager:** records are served only by our read-only `/dev/edr` (`src/edr-mgr/main.c`: `edr_open()`, `edr_devctl()`). Video 0:30.
- **secpol:** a custom `edr { read export erase }` class checked on every request (`image/policy/amber.pol`, `check_perm()`); even root can't erase. Video 2:09–2:24.
- **QTD + pathtrust (hardened image):** signed read-only `/system` with the pinned key; copied code can't run. Video 1:37, 1:58.
- **Real time:** `SCHED_FIFO` 63, `mlockall`, pinned to the attacker's core (`plat_rt_setup()`). Video 0:19 (`pidin` shows `63f`).
- **Power-Safe qnx6 filesystem:** `sync=mandatory` evidence disk (`edr_store_commit()`); 110 power cuts, 0 corrupt. Video 1:28–1:50 (live power cut, boot check PASS).
- **SLM + slogger2:** start and restart each component; the tamper wall comes from `slog2info`. Video 1:58 (153 of 153 attempts denied).
