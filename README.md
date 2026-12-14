# Amber: a crash recorder that survives the crash

Amber is an automotive **event data recorder** (EDR), the car's black box, built on **QNX 8.0**. When a car crashes it has a fraction of a second to save the last 20 seconds of driving before the power goes, and that record must hold up later as evidence.

Amber seals the pre-crash data within a 100 ms deadline and writes it so that a power cut leaves a complete record or none, never a corrupt one. Every record is chained and signed, a compromised app on the same ECU can't touch it, and a local AI model explains the crash in plain English with every sentence tied to the recorded data. It records the core data elements of US 49 CFR Part 563 as amended in December 2024; [docs/part563-mapping.md](docs/part563-mapping.md) lists which ones are covered and which are not.

Built for the QNX Global Hackathon (Automotive & Mobility).

## Why QNX

- **`SCHED_FIFO` 63 and a timer pulse:** the recorder preempts a CPU-burning app pinned to its own core; in our tests it never fell behind (`samples_overrun` stayed 0).
- **A custom secpol class `edr` checked in a resource manager:** the kernel, not the client, tells `/dev/edr` who is asking, so a compromised app can't pass itself off as the investigator.
- **The Power-Safe filesystem (fs-qnx6) with `fsync` and atomic `rename`:** a record is all there or not there after a power cut.
- **SLM:** an ordered start with a boot check first, restarts, and its own user, secpol type and CPU mask for every component.

## What you will see

The dashboard (`node host/server.mjs`, then http://127.0.0.1:8563/) shows the simulated car live, the sealed records, the investigation of one record, the AI reconstruction, the power-cut test results and every tamper attempt.

| | |
|---|---|
| ![A frontal crash on the QNX target: record 80 is sealed within the 100 ms deadline, its phase-1 and full files sit at the end of the shelf](docs/img/crash-sealed-shelf.jpg) | ![The investigation sheet: verified signature and chain, speed and steering before time zero, delta-V during the crash](docs/img/investigation.jpg) |
| A frontal crash. The record is sealed at the trigger and again after the 250 ms pulse; both files verify. | One record: facts, the 5 s and 20 s pre-crash windows and the delta-V curve. |
| ![The AI reconstruction: each sentence carries fact citations; a sentence the checker removed is shown struck through with its reason](docs/img/ai-reconstruction.jpg) | ![Tamper attempts: every attempt by the infotainment decoy is denied, including its attempt to kill edr-recorder](docs/img/tamper-wall.jpg) |
| The AI reconstruction. Every sentence cites facts; the checker removed one it could not match. | Tamper attempts: all nine kinds are denied, including the kill of `edr-recorder`. |
| ![The power-cut test: 20 power cuts, 0 corrupt records, 17 complete and 3 phase 1 only](docs/img/power-cut-scorecard.jpg) | |
| The power-cut test: 20 cuts in the middle of a crash, 0 corrupt records. | |

All five screenshots come from the QNX 8.0 target in QEMU (x86_64): records read with `edr-verify -j` over ssh, tamper lines from the decoy's slog2 log.

## Key properties

- **On time.** The pre-crash record (`event_N_pre.edr`) is sealed and committed within `EDR_PHASE1_DEADLINE_MS` = 100 ms of the trigger, by a `SCHED_FIFO` 63, memory-locked recorder woken by a QNX timer pulse every 10 ms. Each commit is counted as on time or late.
- **Power-cut safe.** Write to `.tmp`, `fsync`, atomic `rename`, `fsync` the directory, on the QNX Power-Safe filesystem, on a raw evidence disk of its own mounted `sync=mandatory,icheck=enable`. After a power cut each event is cleanly absent, phase-1 intact or full intact, and the boot check proves which. See [docs/power-safety.md](docs/power-safety.md).
- **Two phases.** If power lasts through the 250 ms crash pulse, a second file (`event_N_full.edr`) adds the whole delta-V curve on the same hash chain.
- **Tamper-evident.** BLAKE2b hash chain over every file, EdDSA signature per file, recorder key pinned by every verifier. Editing a record, re-signing it with another key, or deleting any record but the newest is detected.
- **Protected.** Separate users and modes for every component, a custom secpol class `edr { read export erase }` enforced by the `/dev/edr` resource manager, and a decoy infotainment app that keeps trying and keeps being denied. See [docs/security.md](docs/security.md).
- **Locked when it matters.** An event at or above 25 km/h delta-V (the simulated airbag threshold) is locked; locked records can never be erased, and an approved erase of an unlocked one leaves a tombstone so the chain still verifies.
- **Explained, not invented.** The AI reader refuses unverified records and drops any sentence whose numbers or claims are not in its cited facts. See [docs/ai-reader.md](docs/ai-reader.md).

## Limitations

- **Open-mode security policy.** The image runs secpol in open mode with every Amber type restricted; platform and login types are unrestricted, and POSIX groups on `/dev/edr` are the second gate. See [docs/security.md](docs/security.md#known-limitations).
- **Root and physical access are out of scope.** Root can edit the policy, the store and the key, and the signing key is created on the target, not provisioned in the IFS, so anyone with uid `edr`, root or the disk can re-sign the chain. See [docs/security.md](docs/security.md#known-limitations).
- **A cut-off tail is not detected.** Deleting the newest event, or only its phase-2 file, looks exactly like a power cut. See [docs/security.md](docs/security.md#hash-chain-signatures-and-key-pinning).
- **No cut inside the phase-1 commit on the target.** In all 90 power cuts the phase-1 record was already on disk; the cleanly-absent case is covered by host tests only. See [docs/power-safety.md](docs/power-safety.md#results).
- **A power cut is QEMU's `kill -9`.** It is a clean loss of power with a drive that has no write cache, not a brown-out, a torn sector or a disk that lies about flushing. See [docs/power-safety.md](docs/power-safety.md#limits).
- **x86_64 under QEMU only, simulated car.** No aarch64 image and no real hardware; every vehicle signal comes from the simulator. See [image/README.md](image/README.md#known-limitations) and [docs/part563-mapping.md](docs/part563-mapping.md).

## Architecture

| Process | Priority and policy | Role | QNX features |
|---|---|---|---|
| `vehicle-sim` | `SCHED_FIFO` 20 | Simulated car: 100 Hz samples on the vehicle bus, TCP telemetry, scenario commands | Timer pulse on a private channel, `/dev/shmem` |
| `edr-recorder` | `SCHED_FIFO` 63, `mlockall`, CPU 0 | Pre-crash rings, Part 563 trigger, two-phase sealed commit | `timer_create` + `MsgReceivePulse`, `ClockCycles`, `mem_lock` ability, SLM runmask, fs-qnx6 |
| `edr-verify` | Default, once at boot | Removes interrupted commits, verifies every file and chain link | SLM one-shot component |
| `edr-mgr` | Default | Read-only `/dev/edr` resource manager: list, export, guarded erase | `resmgr`/`iofunc`, custom `devctl`, `secpol_resmgr_attach`, `secpol_check_permission`, `secpol_transition_type`, slogger2 |
| `decoy-infotainment` | `SCHED_RR` 10, CPU 0, CPU burner | A compromised app that attacks the evidence and tries to kill the recorder | Runs as restricted secpol type `infot_t` (no `signal` ability), `ThreadCtl` runmask |
| `edr-ctl` | Command line | `list`, `info`, `export`, `erase` through `/dev/edr` | `devctl`, `on -T` |

Before them, a one-shot boot step (`amber-edr-disk`, the only Amber step that runs as root) checks the evidence disk with `chkqnx6fs` and mounts it on `/data/edr`; if that fails, nothing else starts. SLM then starts the first five in that order, each as its own user and secpol type, and restarts the simulator, the recorder and edr-mgr if they die. `edr-ctl` is a tool you run by hand.

```mermaid
flowchart LR
  VS["vehicle-sim"] -- "100 Hz samples" --> BUS[("/dev/shmem/amber_vbus")]
  BUS -- "10 ms timer pulse" --> REC["edr-recorder"]
  REC -- "tmp, fsync, rename, dir fsync" --> STORE[("/data/edr: raw disk, fs-qnx6, sync=mandatory")]
  MGR["edr-mgr: /dev/edr"] -- "read only" --> STORE
  DEC["decoy-infotainment"] -. "EPERM" .-> MGR
  DEC -. "EACCES" .-> STORE
  DEC -. "kill: EPERM" .-> REC
  VS -- "TCP telemetry" --> SRV["host/server.mjs + dashboard"]
  SRV -- "ssh: edr-verify -j" --> STORE
```

More: [docs/architecture.md](docs/architecture.md) (data flow, failure handling) and [docs/qnx-evidence.md](docs/qnx-evidence.md) (every QNX feature, where it is used and how to see it working).

## Quick start

Without QNX, on macOS or Linux (needs a C compiler and Node 18 or later):

```bash
host/dev.sh                      # builds the host programs, starts the simulator, recorder and dashboard
                                 # then browse to http://127.0.0.1:8563/ and press "Frontal crash" in the test programme
```

On the QNX 8.0 target, once the [prerequisites](#prerequisites) are in place:

```bash
docker/container.sh                     # build and start the x86_64 build container
docker/qnx-setup.sh                     # one time, if SDP 8.0 is not in ~/qnx800 yet
image/build-image.sh                    # build Amber for x86_64 and the QEMU image in build/vm
host/qemu/provision-edr-disk.sh build/vm   # one time: create and format the evidence disk; leaves the VM booted
node host/server.mjs                    # dashboard at http://127.0.0.1:8563/
```

After that, `host/qemu/run.sh build/vm` boots the VM (stop it with `kill $(cat build/vm/output/qemu.pid)`).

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
make HOST=1 test                          # ring buffer, trigger, record, store, end-to-end pipeline
node host/edr-reader/test-citations.mjs   # the AI reader's citation checker
node host/dashboard/js/test-records.mjs   # dashboard record parsing
node host/dashboard/js/test-scorecard.mjs # dashboard power-cut scorecard
host/qemu/test-plug-pull.sh               # plug-pull harness, dry run
python3 host/plug-pull/test_score.py      # plug-pull scoring
```

### 8. Host-only development mode

No QNX licence? Run `host/doctor.sh` first: it checks GitHub access, your clone and the toolchain, and says which work you can do on this machine.

`host/dev.sh` builds the host programs (`make HOST=1`) and runs the simulator on port 5555, the recorder on `build/host/edr` and the dashboard on 8563. On QNX the platform layer uses timer pulses and `SCHED_FIFO`; on the host it falls back to `nanosleep`, so the same recorder code runs. To use other ports (for example while the VM owns 5555):

```bash
make HOST=1
build/host/vehicle-sim -p 5600 &
build/host/edr-recorder -d build/host/edr &
AMBER_TEL=127.0.0.1:5600 AMBER_HTTP=8600 AMBER_VERIFY="build/host/edr-verify -d build/host/edr -j" node host/server.mjs
```

`build/host/mkrecords <dir> frontal rear-end` writes sealed records offline through the real recorder code.

### 9. Plug-pull campaign

The power-cut test kills QEMU (`kill -9`) at a random moment between 0 and 400 ms after the recorder prints `CRASH_START`, boots again and scores the record directory as absent, pre-only, full or corrupt. The pieces are `host/qemu/plug-pull.sh` (watch the serial log, wait, kill), `host/plug-pull/score.py` (one run) and `host/plug-pull/campaign.py` (totals). How it works: [docs/power-safety.md](docs/power-safety.md#the-plug-pull-campaign).

Run a whole campaign on the VM (fresh evidence disk, 50 cuts, results in `build/plug-pull/<stamp>/`):

```bash
host/qemu/campaign.sh -n 50 --provision     # --provision deletes every record on the evidence disk
```

Results on the raw `sync=mandatory` disk, 90 power cuts in three campaigns: 0 corrupt, 0 absent, 22 pre-only, 68 full, 0 phase-1 commits late. The newest campaign (20 runs, with the recorder that syncs `commit.log`) logged a phase-1 verdict for every run, all on time. No cut landed inside a phase-1 commit; the cleanly-absent branch is covered by host tests. The scorecards are in [docs/evidence/](docs/evidence/): [plug-pull-20-synced-log](docs/evidence/plug-pull-20-synced-log/), [plug-pull-50](docs/evidence/plug-pull-50/) and [plug-pull-20](docs/evidence/plug-pull-20/). The dashboard's "Power-cut test" panel shows the newest campaign in `build/plug-pull/`, or else the newest published one in `docs/evidence/` (the highest `published_order` in its `meta.json`, now plug-pull-20-synced-log).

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
- [docs/ai-reader.md](docs/ai-reader.md): the cited AI reconstruction
- [image/README.md](image/README.md): the target image, boot order, known limitations
- [PLAN.md](PLAN.md): the team's plan from before the work (historical: some numbers differ, and the documents above are current)

## Licence

Amber is licensed under the Apache License 2.0 ([LICENSE](LICENSE)).

Third-party:

- [Monocypher](src/common/monocypher/) (BLAKE2b, EdDSA), vendored, BSD-2-Clause or CC0 at your choice ([LICENCE.md](src/common/monocypher/LICENCE.md)).
- [Barlow and Barlow Condensed](host/dashboard/fonts/) fonts by Jeremy Tribby, SIL Open Font License 1.1 ([OFL.txt](host/dashboard/fonts/OFL.txt)).

QNX SDP 8.0 is not included; install it under your own QNX licence.
