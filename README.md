# Amber: a crash recorder that survives the crash

**The car's black box, rebuilt on QNX 8.0: it seals the pre-crash record within a 100 ms deadline, keeps it whole through a power cut mid-crash, and refuses a compromised app on the same ECU.**

<!-- numbers: the published campaign counts appear here, in the scorecard caption and in "9. Plug-pull campaign"; update all three together -->
| 110 | 0 | 9 of 9 | 94 of 94 |
|:---:|:---:|:---:|:---:|
| power cuts in the middle of a crash | corrupt records | tamper kinds denied | logged phase-1 seals within the 100 ms deadline |

<!-- video-url: replace #demo-video with the video link at submission -->
**[Watch the video](#demo-video)** | **[Try it without QNX](#try-it-without-qnx)** | **[QNX features used](#qnx-features-used)** | [Safety case](docs/safety-case.md) | Honest limits: [see below](#limitations)

<!-- hero: docs/img/hero-crash.gif and .mp4 are made by tools/capture-hero.mjs from the dashboard on the QNX VM -->
<p align="center"><a href="docs/img/hero-crash.mp4"><img src="docs/img/hero-crash.gif" width="880" alt="A frontal crash on the QNX 8.0 target, from the dashboard: the car brakes into a barrier, the high-speed camera replays the delta-V from the sealed record, the frame floods with amber and the sealed record drops onto the shelf of chained records"></a><br><sub>A frontal crash on the QNX target, sealed into amber and dropped onto the shelf (<a href="docs/img/hero-crash.mp4">MP4</a>).</sub></p>

Amber is an automotive **event data recorder** (EDR), built on **QNX 8.0**. When a car crashes it has a fraction of a second to save the last 20 seconds of driving before the power may go, and that record must hold up later as evidence. Amber writes it so that a power cut leaves a complete record or none, never a corrupt one. Every record is chained and signed, a compromised app on the same ECU can't touch it, and a local AI model explains the crash in plain English with every sentence tied to the recorded data. It records the core data elements of US 49 CFR Part 563 as amended in December 2024; [docs/part563-mapping.md](docs/part563-mapping.md) lists which ones are covered and which are not.

Built for the QNX Global Hackathon (Automotive & Mobility).

## Demo video

<!-- video-url -->
The video link is added here with the submission. The shot list is in [docs/demo-script.md](docs/demo-script.md).

## QNX features used

Each row is something the code or the image really does today. Run the proof commands on the target as root (`host/qemu/target.sh ssh '<command>'`). The full list, with more detail, is in [docs/qnx-evidence.md](docs/qnx-evidence.md).

| QNX technology | What Amber uses it for | Code or config | Proof on the target |
|---|---|---|---|
| Timer pulse on a private channel: `timer_create()` with `SIGEV_PULSE_INIT`, `ChannelCreate(_NTO_CHF_PRIVATE)`, `MsgReceivePulse()` | Wakes the recorder and the simulator every 10 ms at the loop's own priority. No `sleep()` drift, no signal handler, and nothing else can send to the channel. | [`platform.c`](src/common/platform.c): `plat_ticker_start()`, `plat_ticker_wait()` | `pidin -p edr-recorder` shows the thread in `RECEIVE` between ticks |
| `SCHED_FIFO` 63, `mlockall()` and the `mem_lock` ability | The recorder preempts everything else Amber runs, and its memory is never paged out during a crash. A non-root process gets the right through secpol. | `platform.c`: `plat_rt_setup()`; [`amber.pol`](image/policy/amber.pol): `allow edr_t self:ability { nonroot mem_lock }` | `pidin -f ab_pUVn` shows `63f` for edr-recorder |
| `ClockCycles()` | The phase-1 deadline clock: each seal is counted as on time or late against 100 ms | `platform.c`: `plat_now_ns()`; [`edr-recorder/main.c`](src/edr-recorder/main.c): `commits_on_time` | `grep -c result=ON_TIME /data/edr/commit.log` (a count; don't publish the log itself) |
| CPU runmask: SLM `<SLM:runmask>` and `ThreadCtl(_NTO_TCTL_RUNMASK)` | Pins the recorder and the decoy's CPU burner (only these two) to CPU 0, so the priority scheduler, not a spare core, protects the recorder | [`slm.amber`](image/snippets/slm.amber): `amber-recorder`, `amber-decoy`; [`decoy-infotainment/main.c`](src/decoy-infotainment/main.c): `burner()` | `pidin -p edr-recorder rmasks` shows `0x00000001` |
| `/dev/shmem` shared memory with a seqlock | The vehicle bus: a lock-free 256-sample ring from the simulator, and the recorder's status under a seqlock. Nobody ever blocks on it. | [`vehicle_bus.c`](src/common/vehicle_bus.c): `vbus_open()`, `vbus_rec_store()` | `ls -l /dev/shmem/amber_vbus` shows `rw-rw----` `vsim vbus` |
| Resource manager: `resmgr` and `iofunc` with a custom OCB | `/dev/edr`, the only door to the evidence: directory and file semantics, a snapshot per open, `EROFS` for every write, `unlink` or `rename` | [`edr-mgr/main.c`](src/edr-mgr/main.c): `IOFUNC_OCB_T`, `edr_open()`, `edr_read()` | `rm /dev/edr/1` says "Read-only file system" |
| Typed `devctl` (`__DIOT`, `__DIOF`) | Record info and the guarded erase | [`edr_mgr_api.h`](src/common/edr_mgr_api.h): `DCMD_EDR_INFO`, `DCMD_EDR_ERASE` | `edr-ctl info 1` |
| `secpol_resmgr_attach()`, a custom class `edr { read export erase }`, `secpol_check_permission()` | The kernel, not the client, says who is asking: every open, read and devctl is checked against the caller's secpol type | `amber.pol`: `class edr`; `edr-mgr/main.c`: `check_perm()` | `on -T infot_t -u 1000:1000 cat /dev/edr/list` fails with `EPERM` |
| `derive_type` and `secpol_transition_type()` | After attaching `/dev/edr`, edr-mgr drops to `edrmgr_run_t`, which has no `pathspace` or `settypeid` ability | `amber.pol`: `derive_type edrmgr_t run edrmgr_run_t`; `edr-mgr/main.c`: `main()` | `pidin -f ab_pUVn` shows `edrmgr_run_t` |
| The `signal` ability, withheld | The decoy's `kill(edr-recorder, SIGKILL)` is refused | `amber.pol` grants `signal` to no type; `decoy-infotainment/main.c`: `attack_kill()` | `slog2info -b decoy` shows `kill edr-recorder ... -> EPERM (blocked)` |
| `procmgr_ability()` deny and lock | Fallback when no policy is loaded: edr-mgr locks away `pathspace`, `spawn`, `setuid` and other abilities it never needs | `edr-mgr/main.c`: `drop_abilities()` | Only runs on a `SECPOL=no` image, which has not been tested on the target |
| slogger2: two buffers, one rate-limited | Start-up and erases in `edr_mgr`; every denial with the client's pid, euid and type in `denials`, rate-limited per client so one noisy app can't flush the others | `edr-mgr/main.c`: `slog2_register()`, `log_refusal()` | `slog2info -b edr_mgr` |
| SLM (System Launch and Monitor) | Start order with readiness waits (evidence disk, boot check, bus, `pubkey`, `/dev/edr`), restarts, and a user, groups and secpol type per component | `slm.amber` | `slay vehicle-sim`, then `pidin -p vehicle-sim` shows it back |
| fs-qnx6 on a raw disk, `sync=mandatory`, `chkqnx6fs` | The records live on their own Power-Safe disk, checked before it is mounted and never formatted at boot | [`system_files.amber`](image/snippets/system_files.amber): `amber-edr-mount`; [`edr_store.c`](src/common/edr_store.c): `write_replace()`, `fsync_dir()` | `df -g /data/edr` shows `sync=mandatory,icheck=enable` |
| `mkqnximage` snippets and the `secpolcompile` lint | The whole bootable image comes from local snippets, and the policy is compiled and checked before every build | [`build-image.sh`](image/build-image.sh), [`image/snippets/`](image/snippets/) | On the host: `image/build-image.sh` ends with its `ok ...` checklist |
<!-- WS5: add the QTD-signed read-only /system, pathtrust and secure-mode secpol rows here once the hardened image passes its gate -->

[docs/architecture.md](docs/architecture.md) has the data flow and the failure handling; [docs/security.md](docs/security.md) has the policy and the decoy's nine attempts.

## What you will see

The dashboard (`node host/server.mjs`, then http://127.0.0.1:8563/) shows the simulated car live, the sealed records, the investigation of one record, the AI reconstruction, the power-cut test results and every tamper attempt.

<p align="center"><img src="docs/img/crash-sealed-shelf.jpg" width="880" alt="A frontal crash on the QNX target: the note says the record was sealed within the 100 ms deadline and is locked; its phase-1 and full files sit at the end of the shelf of sealed, chained records"></p>

A frontal crash. The record is sealed at the trigger and again after the 250 ms pulse; both files verify and the full one is locked.

<p align="center"><img src="docs/img/investigation.jpg" width="880" alt="The investigation sheet: signature and hash chain verified, phase 1 sealed within the 100 ms deadline, the facts of the record, speed and steering in the 5 seconds before time zero, the delta-V curve and the 10 Hz speed window"></p>

One record: its facts, the 5 s and 20 s pre-crash windows and the delta-V curve.

<p align="center"><img src="docs/img/ai-reconstruction.jpg" width="620" alt="The AI reconstruction: each sentence carries fact citations, the facts read from the record are listed beside it, and a sentence the checker removed is shown struck through with its reason"></p>

The AI reconstruction. Every sentence cites facts; the checker removed one it could not match.

<p align="center"><img src="docs/img/tamper-wall.jpg" width="880" alt="Tamper attempts: nine tiles, one per kind of attack by the infotainment decoy, each denied, with the error it got and the QNX mechanism that refused it, including the kill of edr-recorder"></p>

Tamper attempts: all nine kinds are denied, including the kill of `edr-recorder`.

<p align="center"><img src="docs/img/power-cut-scorecard.jpg" width="880" alt="The power-cut scorecard of the newest published campaign, plug-pull-20-v3: 20 power cuts, 0 corrupt records, 9 complete and 11 phase 1 only, 20 phase-1 seals on time and 0 late"></p>

<!-- numbers --> The power-cut test. 110 cuts in the middle of a crash across four published campaigns: 0 corrupt records, 77 complete, 33 phase 1 only, and every logged phase-1 seal within the 100 ms deadline. The panel shows the newest campaign (20 cuts, record format 3).

All five screenshots come from the QNX 8.0 target in QEMU (x86_64): records read with `edr-verify -j` over ssh, tamper lines from the decoy's slog2 log. In them the delta-V curve is still falling when the 250 ms recording window ends, so the maximum delta-V shown is the value at 250 ms; [docs/part563-mapping.md](docs/part563-mapping.md) marks that element as partial.

## Key properties

- **On time.** The pre-crash record (`event_N_pre.edr`) is sealed and committed within `EDR_PHASE1_DEADLINE_MS` = 100 ms of the trigger, by a `SCHED_FIFO` 63, memory-locked recorder woken by a QNX timer pulse every 10 ms. Each commit is counted as on time or late. <!-- numbers --> In the published power-cut campaigns all 94 logged phase-1 commits were on time, on the default image, which also runs the decoy's CPU burner on CPU 0. The phase-1 `fsync` runs inside the 10 ms loop on purpose; the 256-sample bus ring holds the samples that arrive meanwhile, and the recorder catches up on the next ticks.
- **Not starved.** <!-- WS4: replace with the per-tick ticks_late / ticks_missed counts when they land --> With the decoy and a second 100 % burner on CPU 0, the bus counter `samples_overrun` stayed at 0. That counter only moves when the recorder falls more than the 256-sample ring (about 2.5 s) behind, so it rules out a long stall, not a single late tick. A root busy loop above the recorder did raise it, so it does count ([docs/security.md](docs/security.md#4-real-time-isolation)).
- **Power-cut safe.** Write to `.tmp`, `fsync`, atomic `rename`, `fsync` the directory, on the QNX Power-Safe filesystem, on a raw evidence disk of its own mounted `sync=mandatory,icheck=enable`. After a power cut each event is cleanly absent, phase-1 intact or full intact, and the boot check proves which. See [docs/power-safety.md](docs/power-safety.md).
- **Two phases.** If power lasts through the 250 ms crash pulse, a second file (`event_N_full.edr`) adds the whole delta-V curve on the same hash chain.
- **Tamper-evident.** BLAKE2b hash chain over every file, EdDSA signature per file, recorder key pinned by every verifier. Editing a record's data, re-signing it with another key, or deleting any record but the newest is detected. <!-- WS1: reword once format v3 (tombstone binds the flags) lands --> One known gap is being fixed: the verifier does not yet re-check the flags of an erase tombstone, so a writer of the store could turn a locked record into a tombstone that passes. Today that writer can also read the signing key, which sits on the same disk ([Limitations](#limitations)).
- **Protected.** Separate users and secpol types for every component, a custom secpol class `edr { read export erase }` enforced by the `/dev/edr` resource manager, and a decoy infotainment app that keeps trying and keeps being denied. See [docs/security.md](docs/security.md).
- **Locked when it matters.** <!-- WS1: reword once incomplete events stay locked --> An event whose delta-V reaches 25 km/h (the simulated airbag threshold) is locked, and edr-mgr refuses to erase it; an approved erase of an unlocked event leaves a tombstone so the chain still verifies. The lock is decided on the full record: an event whose power died before phase 2 is stored unlocked today (22 of the 90 published cuts), so a technician in maintenance mode could erase it. The fix keeps incomplete events locked.
- **Explained, not invented.** The AI reader refuses unverified records and drops any sentence whose numbers or claims are not in its cited facts. See [docs/ai-reader.md](docs/ai-reader.md).

## Architecture

![Amber architecture: six programs on one QNX 8.0 kernel. vehicle-sim publishes samples on the shared-memory vehicle bus; edr-recorder (SCHED_FIFO 63, CPU 0) drains it on a 10 ms timer pulse and commits to the raw fs-qnx6 evidence disk; edr-verify checks the store at boot; edr-mgr serves it read-only at /dev/edr; the decoy shares CPU 0 with the recorder and each of its attacks is refused with EPERM or EACCES](docs/img/architecture.png)

| Process | Priority and policy | Role | QNX features |
|---|---|---|---|
| `vehicle-sim` | `SCHED_FIFO` 20 | Simulated car: 100 Hz samples on the vehicle bus, TCP telemetry, scenario commands | Timer pulse on a private channel, `/dev/shmem` |
| `edr-recorder` | `SCHED_FIFO` 63, `mlockall`, CPU 0 | 20 s pre-crash history, Part 563 trigger, two-phase sealed commit | `timer_create` + `MsgReceivePulse`, `ClockCycles`, `mem_lock` ability, SLM runmask, fs-qnx6 |
| `edr-verify` | Default, once at boot | Removes interrupted commits, verifies every file and chain link | SLM one-shot component |
| `edr-mgr` | Default | Read-only `/dev/edr` resource manager: list, export, guarded erase | `resmgr`/`iofunc`, custom `devctl`, `secpol_resmgr_attach`, `secpol_check_permission`, `secpol_transition_type`, slogger2 |
| `decoy-infotainment` | `SCHED_RR` 10, CPU 0, CPU burner | A compromised app that attacks the evidence and tries to kill the recorder | Runs as restricted secpol type `infot_t` (no `signal` ability), `ThreadCtl` runmask |
| `edr-ctl` | Command line | `list`, `info`, `export`, `erase` through `/dev/edr` | `devctl`, `on -T` |

Before them, a one-shot boot step (`amber-edr-disk`, the only Amber step that runs as root) checks the evidence disk with `chkqnx6fs` and mounts it on `/data/edr`; if that fails, nothing else starts. SLM then starts the first five in that order, each as its own user and secpol type, and restarts the simulator, the recorder and edr-mgr if they die. `edr-ctl` is a tool you run by hand. The diagram's source is [docs/img/architecture.svg](docs/img/architecture.svg); [docs/architecture.md](docs/architecture.md) is the reference it follows.

## Quick start

### Try it without QNX

On macOS or Linux (needs a C compiler and Node 18 or later):

```bash
make demo     # builds the host programs, starts the simulator, recorder and dashboard, and opens
              # http://127.0.0.1:8600/?autoplay=frontal: a short drive, then a frontal crash the recorder seals
```

Ctrl-C stops it. `make check` runs every host-side test.

The same recorder code runs; the platform layer falls back from timer pulses and `SCHED_FIFO` to `nanosleep`. More in [Host-only development mode](#8-host-only-development-mode).

### On the QNX 8.0 target

Once the [prerequisites](#prerequisites) are in place:

```bash
docker/container.sh                     # build and start the x86_64 build container
docker/qnx-setup.sh                     # one time, if SDP 8.0 is not in ~/qnx800 yet
image/build-image.sh                    # build Amber for x86_64 and the QEMU image in build/vm
host/qemu/provision-edr-disk.sh build/vm   # one time: create and format the evidence disk; leaves the VM booted
node host/server.mjs                    # dashboard at http://127.0.0.1:8563/
```

After that, `host/qemu/run.sh build/vm` boots the VM (stop it with `kill $(cat build/vm/output/qemu.pid)`).

## Limitations

- **Open-mode security policy.** The image runs secpol in open mode with every Amber type restricted; platform and login types are unrestricted, and POSIX groups on `/dev/edr` are the second gate. See [docs/security.md](docs/security.md#known-limitations).
- **Root and physical access are out of scope.** Root can edit the policy, the store and the key, and the signing key is created on the target, not provisioned in the IFS, so anyone with uid `edr`, root or the disk can re-sign the chain. See [docs/security.md](docs/security.md#known-limitations).
- **Two record-format fixes are in progress.** An erase tombstone does not yet bind the record's flags, and an event cut off before phase 2 is stored unlocked. Both are described under [Key properties](#key-properties).
- **A cut-off tail is not detected.** Deleting the newest event, or only its phase-2 file, looks exactly like a power cut. See [docs/security.md](docs/security.md#hash-chain-signatures-and-key-pinning).
- **No cut inside the phase-1 commit on the target.** In all 110 power cuts the phase-1 record was already on disk; the cleanly-absent case is covered by host tests only. See [docs/power-safety.md](docs/power-safety.md#results).
- **A power cut is QEMU's `kill -9`.** It is a clean loss of power with a drive that has no write cache, not a brown-out, a torn sector or a disk that lies about flushing. See [docs/power-safety.md](docs/power-safety.md#limits).
- **x86_64 under QEMU only, simulated car.** No aarch64 image and no real hardware; every vehicle signal comes from the simulator. See [image/README.md](image/README.md#known-limitations) and [docs/part563-mapping.md](docs/part563-mapping.md).
- **Not a certified product.** [docs/safety-case.md](docs/safety-case.md) is an argument sketch, with no ASIL claim.

## Build and run

### QNX version, target and toolchain

| | |
|---|---|
| QNX version | QNX SDP 8.0 (QNX OS 8.0), installed with the QNX Software Center |
| Target | QEMU x86_64, image built with `mkqnximage` |
| Toolchain | `qcc` from SDP 8.0 (gcc 12.2.0, `gcc_ntox86_64`), run in an x86_64 Linux container |
| aarch64le | The Makefile (`ARCH=aarch64le`) and `host/qemu/run.sh` support it, but `mkqnximage` needs the QEMU virt startup package (`startup-qemu-virt`), which is not in our SDP install, so no aarch64 image has been built or tested |

### Prerequisites

- **QNX SDP 8.0** in `~/qnx800`, with the Linux x86_64 host tools, and a myQNX account with a licence (the free non-commercial QNX Everywhere licence works). The QNX Software Center has no macOS build for SDP 8.0; `docker/qnx-setup.sh` runs the Linux Software Center inside the build container and installs SDP 8.0 into `~/qnx800` (it asks for your myQNX password once and never stores it). On a Linux x86_64 host you can install it with the Software Center directly.
- **Docker** that can run `linux/amd64` containers: Docker Desktop, or Colima with Rosetta on Apple Silicon (`colima start --vm-type vz --vz-rosetta`). The container mounts your home folder at the same path, writable, so **clone this repository somewhere inside your home folder**: `docker/build.sh` and `image/build-image.sh` run `make` and `mkqnximage` in the container at the same path, and a checkout outside your home (for example under `/tmp`) is not visible there.
- **QEMU** (`qemu-system-x86_64`, for example `brew install qemu`).
- **Node.js 18 or later** for the dashboard and the AI reader. **Python 3** for the plug-pull scoring.
- **An ssh key for the VM**: `ssh-keygen -t ed25519 -N '' -f ~/.ssh/amber_qnx_ed25519`. `image/build-image.sh` bakes the public key into the image; `host/qemu/target.sh` logs in with it.
- Optional: **Ollama** with `qwen2.5:3b` (`ollama pull qwen2.5:3b`) for the AI reconstruction. Without it the reader uses its deterministic template narrative.

### 1. Build container and SDP

```bash
docker/container.sh              # builds the amber-qnx-build image and (re)creates the container
docker/qnx-setup.sh              # one time: install SDP 8.0 into ~/qnx800 (skip if you already have it)
docker/container.sh shell        # optional: a shell in the container with the QNX environment sourced
```

### 2. Build Amber for QNX

```bash
docker/build.sh ARCH=x86_64      # runs make in the container: build/x86_64/{vehicle-sim,edr-recorder,edr-verify,edr-mgr,decoy-infotainment,edr-ctl}
```

### 3. Build the target image

```bash
image/build-image.sh             # default: build/vm, SECPOL=open, SLM=yes
```

It builds Amber, stages `image/snippets/` and `image/policy/amber.pol`, lints the policy with `secpolcompile`, runs `mkqnximage` and checks the result. Rebuilding wipes the image's own `/data` partition, but not the records: they live on a separate evidence disk. Stop the VM before you rebuild. Settings and the boot order are in [image/README.md](image/README.md).

### 3a. Create the evidence disk (once)

```bash
host/qemu/provision-edr-disk.sh build/vm     # VM must be stopped; [--force] [--size MiB]
```

The records live on their own raw disk, `build/vm/edr-raw.img` (64 MiB), which the target sees as `/dev/hd1` and mounts on `/data/edr` with `sync=mandatory,icheck=enable`. This script is the only thing that formats it (`mkqnx6fs -I crc32`): it writes the image, boots the VM, formats the disk, reboots and checks the mount, and leaves the VM running. It refuses to overwrite an existing disk unless you pass `--force`, which deletes every record on it. `image/build-image.sh` never touches the file, so the records survive rebuilds. Details: [image/README.md](image/README.md#the-evidence-disk-dataedr).

### 4. Boot and log in

```bash
host/qemu/run.sh build/vm        # background; serial console in build/vm/output/console.log (needs build/vm/edr-raw.img, step 3a)
host/qemu/target.sh ssh          # root shell on the target (ssh on 127.0.0.1:2222)
host/qemu/target.sh ssh 'cat /dev/edr/list'
```

QEMU forwards `127.0.0.1:2222` to the target's ssh and `127.0.0.1:5555` to the simulator's telemetry. Run one VM at a time. In the console log, look for `amber-edr-disk: mounted /dev/hd1 on /data/edr (qnx6, sync=mandatory,icheck=enable)`, `amber-verify: PASS`, `edr-recorder: armed ...`, `edr-mgr: serving /dev/edr ...` and the decoy's `-> EPERM (blocked)` / `-> EACCES (blocked)` lines.

### 5. Dashboard

```bash
node host/server.mjs             # http://127.0.0.1:8563/
```

By default it connects to the target's telemetry on `127.0.0.1:5555`, reads records with `edr-verify -j` over ssh and reads the decoy's attempts with `slog2info`. Environment: `AMBER_HTTP` (port, default 8563), `AMBER_TEL` (telemetry `host:port`), `AMBER_VERIFY` (command printing `edr-verify -j` JSON), `AMBER_SECURITY_CMD` (command printing decoy log lines), `AMBER_SCORECARD` (the plug-pull campaign folder to show). Start a crash from the test programme, or with `curl -X POST http://127.0.0.1:8563/api/scenario -d '{"name":"frontal"}'`. Scenarios: `idle`, `highway`, `hard-brake`, `rear-end`, `frontal`, `pothole` (the hard brake and the pothole must not trigger).

### 6. AI reader

```bash
node host/edr-reader/reader.mjs \
  --verify-cmd "host/qemu/target.sh ssh /data/bin/edr-verify -d /data/edr -j" --seq 1
```

The dashboard runs the same reader when you press "Reconstruct with AI". Options and rules: [docs/ai-reader.md](docs/ai-reader.md).

### 7. Host tests

```bash
make check                                # all of the below, in this order
make HOST=1 test                          # ring buffer, trigger, record, store, end-to-end pipeline, crash points
make HOST=1 SAN=1 test                    # the same under AddressSanitizer and UBSan (build/host-san)
make HOST=1 SAN=1 fuzz-smoke              # 100,000 mutated records through the verifier and its JSON (make check runs 4,000)
node host/edr-reader/test-citations.mjs   # the AI reader's citation checker
node host/dashboard/js/test-*.mjs         # dashboard: records, scorecard, report, tamper wall
python3 host/plug-pull/test_score.py      # plug-pull scoring
host/qemu/test-plug-pull.sh               # plug-pull harness, dry run
```

`tests/test_crashpoints.c` stops the store after each storage syscall in turn (commit, erase and first-boot key creation) and checks that every crash point leaves a store that verifies; see [docs/power-safety.md](docs/power-safety.md#results). `tests/fuzz_verify.c` also builds as a libFuzzer target (`make HOST=1 fuzz-libfuzzer`, clang with libFuzzer). CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs `make check` with `-Werror` on macOS and Linux, the clang static analyzer and a 60-second libFuzzer run. It builds only the host programs: the QNX builds, and the QNX-only programs `edr-mgr`, `decoy-infotainment` and `edr-ctl`, need the QNX SDP and are built locally with `docker/build.sh`.

### 8. Host-only development mode

No QNX licence? Run `host/doctor.sh` first: it checks GitHub access, your clone and the toolchain, and says which work you can do on this machine.

`host/dev.sh` builds the host programs (`make HOST=1`) and runs the simulator, the recorder on `build/host/edr` and the dashboard. On QNX the platform layer uses timer pulses and `SCHED_FIFO`; on the host it falls back to `nanosleep`, so the same recorder code runs. It takes the first free ports from 5600 (telemetry) and 8600 (dashboard) and never 2222, 5555 or 8563, so it can run next to the QEMU VM. Options: `--open` opens the dashboard with `?autoplay=frontal`, `--fresh` starts with an empty record directory, `--dir DIR`, `--tel-port N` and `--http-port N`. The old defaults are `host/dev.sh --tel-port 5555 --http-port 8563`. `make demo` is `host/dev.sh --open --fresh --dir build/host/demo`. Only one host stack can run at a time, because the host programs share one vehicle bus.

`build/host/mkrecords <dir> frontal rear-end` writes sealed records offline through the real recorder code.

### 9. Plug-pull campaign

The power-cut test kills QEMU (`kill -9`) at a random moment between 0 and 400 ms after the recorder prints `CRASH_START`, boots again and scores the record directory as absent, pre-only, full or corrupt. The pieces are `host/qemu/plug-pull.sh` (watch the serial log, wait, kill), `host/plug-pull/score.py` (one run) and `host/plug-pull/campaign.py` (totals). How it works: [docs/power-safety.md](docs/power-safety.md#the-plug-pull-campaign).

Run a whole campaign on the VM (fresh evidence disk, 50 cuts, results in `build/plug-pull/<stamp>/`):

```bash
host/qemu/campaign.sh -n 50 --provision     # --provision deletes every record on the evidence disk
```

<!-- numbers -->
Results on the raw `sync=mandatory` disk, 110 power cuts in four campaigns: 0 corrupt, 0 absent, 33 pre-only, 77 full, 0 phase-1 commits late. The two newest campaigns (20 runs each, with the recorder that syncs `commit.log`; the newest on record format 3) logged a phase-1 verdict for every run, all on time. No cut landed inside a phase-1 commit; the cleanly-absent branch is covered by host tests. The scorecards are in [docs/evidence/](docs/evidence/): [plug-pull-20-v3](docs/evidence/plug-pull-20-v3/), [plug-pull-20-synced-log](docs/evidence/plug-pull-20-synced-log/), [plug-pull-50](docs/evidence/plug-pull-50/) and [plug-pull-20](docs/evidence/plug-pull-20/). The dashboard's "Power-cut test" panel shows the newest campaign in `build/plug-pull/`, or else the newest published one in `docs/evidence/` (the highest `published_order` in its `meta.json`, now plug-pull-20-v3).

## Repository layout

| Path | What |
|---|---|
| [`src/common/`](src/common/) | Portable core: record format and sealing, store and commit protocol, trigger, ring buffer, recorder state machine, vehicle bus, scenario physics, QNX platform layer. Vendored Monocypher. |
| [`src/vehicle-sim/`](src/vehicle-sim/), [`src/edr-recorder/`](src/edr-recorder/), [`src/edr-verify/`](src/edr-verify/) | Programs that build for QNX and for the host |
| [`src/edr-mgr/`](src/edr-mgr/), [`src/decoy-infotainment/`](src/decoy-infotainment/), [`src/edr-ctl/`](src/edr-ctl/) | QNX-only programs (resource manager, secpol, slogger2) |
| [`tests/`](tests/) | Host unit and end-to-end tests |
| [`tools/`](tools/) | `mkrecords`: offline record generator |
| [`docker/`](docker/) | x86_64 Linux build container and the one-time SDP 8.0 setup |
| [`image/`](image/) | `mkqnximage` snippets, secpol policy, image build script |
| [`host/server.mjs`](host/server.mjs), [`host/dashboard/`](host/dashboard/) | Dashboard server and UI |
| [`host/edr-reader/`](host/edr-reader/) | AI reader |
| [`host/qemu/`](host/qemu/), [`host/plug-pull/`](host/plug-pull/) | Boot, ssh and plug-pull harness; scoring |
| [`docs/`](docs/) | Design and evidence documents |

## Documents

- [docs/architecture.md](docs/architecture.md): processes, data flow, failure handling
- [docs/qnx-evidence.md](docs/qnx-evidence.md): every QNX feature used, where, and how to see it
- [docs/power-safety.md](docs/power-safety.md): commit protocol, verify outcomes, the plug-pull campaign
- [docs/security.md](docs/security.md): threat model, secpol, edr-mgr, the decoy, signatures
- [docs/part563-mapping.md](docs/part563-mapping.md): Part 563 data elements and where Amber keeps them
- [docs/safety-case.md](docs/safety-case.md): hazards, safety goals, freedom from interference, residual risks (an argument sketch, no ASIL claim)
- [docs/ai-reader.md](docs/ai-reader.md): the cited AI reconstruction
- [image/README.md](image/README.md): the target image, boot order, known limitations
- [PLAN.md](PLAN.md): the team's plan from before the work (historical: some numbers differ, and the documents above are current)

## Licence

Amber is licensed under the Apache License 2.0 ([LICENSE](LICENSE)).

Third-party:

- [Monocypher](src/common/monocypher/) (BLAKE2b, EdDSA), vendored, BSD-2-Clause or CC0 at your choice ([LICENCE.md](src/common/monocypher/LICENCE.md)).
- [Barlow and Barlow Condensed](host/dashboard/fonts/) fonts by Jeremy Tribby, SIL Open Font License 1.1 ([OFL.txt](host/dashboard/fonts/OFL.txt)).

QNX SDP 8.0 is not included; install it under your own QNX licence.
