# Amber architecture

Amber is six small QNX programs, a few boot scripts and host tools. The parts that must never miss a deadline (the recorder and the simulated car) share nothing with the rest except one shared-memory region. Everything else, from the evidence server to the dashboard, can fail or misbehave without touching the record.

## Processes on the target

| Process | Scheduling | Runs as | Role |
|---|---|---|---|
| [`vehicle-sim`](../src/vehicle-sim/main.c) | Main loop `SCHED_FIFO` 20; telemetry thread at the default priority | `vsim` (62), group `vbus` (64), secpol type `sim_t` | Steps the vehicle model every 10 ms and publishes one sample per tick on the vehicle bus. Serves JSON telemetry over TCP (20 lines a second) and accepts `scenario <name>` commands. |
| [`edr-recorder`](../src/edr-recorder/main.c) | `SCHED_FIFO` 63 (the highest priority a non-root process may use by default), `mlockall()`, pinned to CPU 0 | `edr` (60), groups `edr`, `vbus`, type `edr_t` | Drains the bus every 10 ms, keeps the 20.3 s pre-crash history, detects the event, seals and commits the two record files. No networking. The loop allocates no memory of its own: the history and the records are static, and the `commit.log` line is written with `open`/`write` from a stack buffer after the deadline clock stops. |
| [`edr-verify`](../src/edr-verify/main.c) | Default, once at boot (`amber-verify` SLM component) | `edr` (60), type `edr_t` | Removes interrupted commits (`.tmp`), checks every file, signature and chain link, prints the verdict on the console. Also used by the host tools (`-j`). |
| [`edr-mgr`](../src/edr-mgr/main.c) | Default (single-threaded resource manager) | `edrmgr` (61), groups `edrmgr`, `edr`; type `edrmgr_t`, then `edrmgr_run_t` | The only sanctioned way to read evidence: a read-only resource manager at `/dev/edr` that checks every request against the custom secpol class `edr { read export erase }`. |
| [`decoy-infotainment`](../src/decoy-infotainment/main.c) | `SCHED_RR` 10, pinned to CPU 0 (SLM runmask, and the burner thread pins itself with `ThreadCtl(_NTO_TCTL_RUNMASK)`), a CPU burner thread at 50 % duty | `infot` (63), type `infot_t` | A stand-in for a compromised infotainment app on the same ECU. Every 5 s it makes 10 attempts on the open image to delete, alter, steal or spoof evidence, to open the recorder program for writing, and to kill `edr-recorder` with `SIGKILL`; the hardened image adds a copied payload (pathtrust) and a flood of `/dev/edr/list`. Every attempt must fail. |
| [`edr-ctl`](../src/edr-ctl/main.c) | Command line | Whoever runs it (`on -T <type> -u <user>`) | Client of `/dev/edr`: `list`, `info`, `export`, `erase`. |

The start order, users, groups, types, CPU masks and restart rules come from the SLM configuration in [`image/snippets/slm.amber`](../image/snippets/slm.amber). [`image/snippets/post_start.~90.amber`](../image/snippets/post_start.~90.amber) gives the same order without SLM (`SLM=no`). See [`image/README.md`](../image/README.md) for the full table.

Before any of these, a root one-shot SLM component, `amber-edr-disk`, checks and mounts the raw evidence disk on `/data/edr` (see [section 9](#9-slm-system-launch-and-monitor)).

CPU masks, as set in `slm.amber` and checked with `pidin rmasks` on the target: `edr-recorder` and both decoy threads run with runmask `0x1` (CPU 0 only) on a 2-CPU VM (`-smp 2`). The other components are not pinned. The decoy's kill attempt finds the recorder by the owner of its `/proc/<pid>` entry and gets `EPERM`: `infot_t` has no `signal` ability (see [security.md](security.md#killing-the-recorder)).

## Data flow

![Amber architecture: six programs on one QNX 8.0 kernel, the shared-memory vehicle bus, the raw evidence disk, the /dev/edr gate, CPU 0 shared by the recorder and the decoy, and the decoy's refused attacks](img/architecture.png)

The picture ([source](img/architecture.svg)) and the chart below show the same processes and links; each link in the picture carries the QNX call or protocol it uses.

```mermaid
flowchart LR
  subgraph T["QNX 8.0 target (QEMU x86_64)"]
    VS["vehicle-sim<br/>FIFO 20, 100 Hz pulse loop"]
    BUS[("/dev/shmem/amber_vbus<br/>256-sample ring + seqlock status")]
    REC["edr-recorder<br/>FIFO 63, mlockall, CPU 0"]
    STORE[("/data/edr: raw disk /dev/hd1, fs-qnx6<br/>sync=mandatory, icheck=enable<br/>event_N_pre.edr, event_N_full.edr")]
    VER["edr-verify -c<br/>(once at boot)"]
    MGR["edr-mgr<br/>/dev/edr resource manager"]
    CTL["edr-ctl"]
    DEC["decoy-infotainment<br/>RR 10, CPU 0"]
    VS -- "sample every 10 ms" --> BUS
    BUS -- "drained on a 10 ms timer pulse" --> REC
    REC -- "recorder status" --> BUS
    REC -- "tmp, fsync, rename, dir fsync" --> STORE
    VER -- "verify, remove .tmp" --> STORE
    MGR -- "read only" --> STORE
    CTL -- "open, read, devctl" --> MGR
    DEC -. "EPERM from the edr class" .-> MGR
    DEC -. "EACCES from file modes" .-> STORE
    DEC -. "EACCES from shm mode" .-> BUS
    DEC -. "EPERM: no signal ability" .-> REC
  end
  VS -- "TCP 5555, JSON lines" --> SRV["host/server.mjs"]
  SRV -- "ssh: edr-verify -j" --> STORE
  SRV --> UI["dashboard in the browser"]
  SRV --> AI["host/edr-reader<br/>(local Ollama model)"]
```

### 1. Vehicle bus (shared memory and a seqlock)

[`src/common/vehicle_bus.c`](../src/common/vehicle_bus.c) maps one POSIX shared-memory object, `/amber_vbus` (on QNX it appears as `/dev/shmem/amber_vbus`, mode 0660, `vsim:vbus`). It has two parts, each with a single writer:

- **Sample ring** (256 samples, 2.56 s). Only `vehicle-sim` writes it. `vbus_publish()` stores the sample, then advances `write_idx` with a release store. `vbus_read_new()` reads `write_idx` with an acquire load and copies everything new. If the reader ever falls more than the ring behind, it skips ahead and counts the lost samples in `samples_overrun`.
- **Recorder status** (state, event and commit counters, heartbeat). Only `edr-recorder` writes it, under a seqlock: the sequence counter is odd while a write is in progress, and a reader retries until it sees the same even value before and after its copy. `vehicle-sim` reads it to put the recorder status into the telemetry stream.

Nobody blocks on the bus. The recorder never waits for the simulator and the simulator never waits for the recorder.

### 2. Timer pulse loop

Both real-time loops use [`plat_ticker_start()` / `plat_ticker_wait()`](../src/common/platform.c): a private channel (`ChannelCreate(_NTO_CHF_PRIVATE)`), a side-channel connection to it, and a `CLOCK_MONOTONIC` timer (`timer_create()` with a `SIGEV_PULSE_INIT` event) that fires every 10 ms. The thread blocks in `MsgReceivePulse()`. The pulse carries the thread's own priority (63 for the recorder), so the kernel schedules the woken thread at that priority. There is no `sleep()` drift and no signal handler.

On the development host the same functions fall back to `nanosleep()`, so the whole pipeline runs and is tested on a Mac or Linux machine.

### 3. Pre-crash history

[`src/common/recorder.c`](../src/common/recorder.c) keeps one fixed-size history of the last 20.3 s at 100 Hz (2,030 samples, static, no allocation). At the trigger it copies two pre-crash windows out of it, both ending exactly at time zero:

- `pre[]`: the last 5 s at 100 Hz (500 samples),
- `pre10[]`: every tenth sample back to -19.9 s (200 samples at 10 Hz).

### 4. Trigger

[`src/common/crash_detect.c`](../src/common/crash_detect.c) keeps the delta-V increment of the last 15 samples (150 ms) and fires when their sum reaches 8 km/h in magnitude, the Part 563 event threshold. The sum is recomputed from the 15 values each time, so float error cannot build up.

Time zero follows Part 563's continuously running algorithm: it is the start of the first 20 ms interval in which delta-V exceeds 0.8 km/h, so ordinary braking does not set it and a crash pulse sets it at its onset (never more than the trigger window before the triggering sample). The recorded delta-V is cumulative from time zero. End of event is the first point after time zero where the delta-V within 20 ms is 0.8 km/h or less again; the maximum delta-V is taken over 0 to 300 ms or end of event plus 30 ms, whichever is shorter.

A 1 s hold-off after each event keeps one crash from being recorded twice.

### 5. Two-phase commit

The recorder state machine is `ARMED → COMMITTING (phase 1) → CAPTURING → COMMITTING (phase 2) → ARMED`.

- **Phase 1, at the trigger.** The recorder notes the time (before the ring freeze, so the deadline covers freeze, seal and commit), copies both pre-crash windows and the delta-V since time zero into the record, seals it and commits `event_N_pre.edr`. It must be durable within `EDR_PHASE1_DEADLINE_MS` (100 ms). The recorder prints `CRASH_START seq=N` on its console just before this commit, which is what the plug-pull harness waits for.
- **Capturing.** Delta-V keeps accumulating until it covers 0 to 250 ms after time zero (26 stored points), or up to 300 ms if the event has not ended by then, for the maximum delta-V.
- **Phase 2.** The recorder commits `event_N_full.edr`: the same pre-crash data plus the whole 250 ms delta-V window. Its `prev_hash` is the hash of the phase-1 file, so both files sit on the same chain.

The phase-1 commit, `fsync` included, runs inside the recorder's 10 ms loop on purpose: the record is durable before the loop does anything else. Meanwhile the simulator keeps publishing into the 256-sample bus ring, and on the next ticks the recorder drains everything new (up to 64 samples a tick), so no sample is lost unless it falls more than the ring behind (`samples_overrun`).

If power fails before phase 2, the phase-1 file alone is a valid, verifiable record. The recorder counts phase-1 commits as on time or late against the deadline (`commits_on_time`, `commits_late`) and failed commits as `commits_failed`. Those counters go to the bus, the dashboard and `commit.log`.

Any record whose largest delta-V reaches 25 km/h (the simulated airbag threshold) is flagged `AIRBAG` and `LOCKED`, and edr-mgr refuses to erase a locked event. The lock is decided on the delta-V seen so far, so an event whose power died before phase 2 (phase-1 file only, sealed at the trigger, around 8 km/h) is not locked; edr-mgr refuses to erase it anyway, as an incomplete event kept as evidence. In record format 3 the signed hash covers the header, flags included, so a locked record cannot be turned into an erase tombstone that passes. See [security.md](security.md#erase-by-tombstone).

### 6. Store

[`src/common/edr_store.c`](../src/common/edr_store.c) writes each file with the crash-safe protocol in [power-safety.md](power-safety.md): write `event_N_<phase>.tmp`, `fsync`, `rename` to `.edr`, `fsync` the directory. It never overwrites a committed file (`EEXIST`). A 16-record space reserve (`/data/edr/.reserve`, real allocated blocks) is released three records at a time if a commit fails with `ENOSPC`.

Each file is a fixed 19,916-byte little-endian record ([`edr_record.h`](../src/common/edr_record.h)): header, 500 samples at 100 Hz, 200 samples at 10 Hz, 26 delta-V points, a BLAKE2b-256 hash over everything before it (including the previous file's hash) and an EdDSA signature over that hash.

### 7. edr-mgr resource manager

[`src/edr-mgr/main.c`](../src/edr-mgr/main.c) attaches `/dev/edr` with `secpol_resmgr_attach()` and serves:

| Path | Content | Needs |
|---|---|---|
| `/dev/edr` | Directory: `list` and one entry per event | `edr:read` |
| `/dev/edr/list` | One line per file: `seq phase locked max_dv_kmh status`, from a full verification of the store | `edr:read` |
| `/dev/edr/<seq>` | The raw sealed bytes of the event's most complete file (`full`, else `pre`) | `edr:read` to open, `edr:export` to read |
| `devctl(DCMD_EDR_INFO)` | Summary of one record or of the store | `edr:read` |
| `devctl(DCMD_EDR_ERASE)` | Replace an unlocked event with tombstones | `edr:erase`, the maintenance group, and edr-mgr started with `-E` |

Writes, truncation, `unlink`, `rename`, `chmod`, `chown`, `mknod` and `link` all return `EROFS`. Every denial is logged to slogger2 with the client's pid, euid and secpol type. Details are in [security.md](security.md).

### 8. Verify at boot

The SLM component `amber-verify` runs `amber-boot-verify` (a script in [`image/snippets/system_files.amber`](../image/snippets/system_files.amber)) before the simulator and recorder start. It runs `edr-verify -c -d /data/edr`, which removes leftover `.tmp` files and checks every file, signature, pinned key, sequence number and chain link. The verdict goes to the console as `amber-verify: PASS` or `amber-verify: FAIL ...`. The script always exits 0, so a failed check never stops the recorder from recording the next crash.

The recorder itself also removes `.tmp` leftovers when it starts, then continues the chain from the newest committed file.

### 9. SLM (System Launch and Monitor)

[`image/snippets/slm.amber`](../image/snippets/slm.amber) declares six components with dependencies: `amber-edr-disk` and `amber-verify` (each runs once), then `amber-vehicle-sim`, `amber-recorder`, `amber-edr-mgr` and `amber-decoy`. Each one waits for the previous one to be really ready: the disk mounted, the boot check done, the shared-memory object, then `/data/edr/pubkey` (written before the recorder arms), then `/dev/edr`. SLM restarts the simulator, the recorder and edr-mgr if they die (`<SLM:repair>restart</SLM:repair>`).

- **`amber-edr-disk`** runs `amber-edr-mount` as root with secpol type `slm_t` (the same type as the platform's own root-fs mount; `mount` needs it). It waits for `/dev/hd1`, runs `chkqnx6fs -v` (check only, never repair), then `mount -t qnx6 -o sync=mandatory,icheck=enable /dev/hd1 /data/edr`, and confirms the mount with `df -g`. It never formats. On any failure it prints `amber-edr-disk: ERROR ...` on the console and exits 1, so `/data/edr` does not exist and nothing after it starts.
- **`amber-recorder`** starts through `amber-recorder-start`, which runs `amber-edr-check` (qnx6, from `/dev/hd1`, mounted on `/data/edr` itself, with both options) and only then `exec`s `edr-recorder`. `amber-boot-verify` runs the same check first.

Every other component has an explicit user, groups and secpol type, so the disk mount is the only Amber step that runs as root.

## Host side

| Program | Role |
|---|---|
| [`host/server.mjs`](../host/server.mjs) | Node server, no dependencies. Relays telemetry to the browser (Server-Sent Events), forwards scenario commands, runs `edr-verify -j` on the target over ssh (or locally), runs the AI reader, reads the decoy's slog2 lines. |
| [`host/dashboard/`](../host/dashboard/) | The browser UI: live view of the car, sealed-record shelf, investigation sheet, tamper attempts. |
| [`host/edr-reader/`](../host/edr-reader/) | The AI reader, see [ai-reader.md](ai-reader.md). |
| [`host/qemu/`](../host/qemu/) | Boot the image (`run.sh`), run commands on it (`target.sh`), plug-pull harness (`plug-pull.sh`), campaign driver (`campaign.sh`). |
| [`host/plug-pull/`](../host/plug-pull/) | Scoring of one power-cut run (`score.py`) and of a campaign (`campaign.py`). |
| [`tools/mkrecords.c`](../tools/mkrecords.c) | Runs scenarios offline through the real recorder code and writes sealed records, for developing the dashboard and the reader without a target. |

## Failure handling

| Failure | What happens |
|---|---|
| Power cut during a commit | The `.tmp` file is removed at the next boot (`edr-verify -c`) and when the recorder starts. The event is either cleanly absent, phase-1 intact or full intact. See [power-safety.md](power-safety.md). |
| Power cut between phase 1 and phase 2 | `event_N_pre.edr` stays and verifies. The record says phase 1. |
| `edr-recorder` dies | SLM restarts it. It keeps the same ignition cycle (a per-boot marker in `/dev/shmem`), cleans up `.tmp` files and continues the chain from the newest file. |
| `vehicle-sim` dies | SLM restarts it. It maps the existing bus (the magic number is still there) and `write_idx` carries on, so the recorder just sees new samples. |
| `edr-mgr` dies | SLM restarts it. Evidence is unaffected: edr-mgr never writes it. |
| Recorder falls behind the bus | It skips to the newest data and adds the lost samples to `samples_overrun`, which the dashboard shows. |
| A commit fails (`EIO`, `ENOSPC` after the reserve, ...) | `commits_failed` goes up, the recorder logs it, re-arms after a 1 s hold-off. |
| Evidence disk missing, unformatted or failing `chkqnx6fs` | `amber-edr-disk` prints `amber-edr-disk: ERROR ...` on the console and exits 1. `/data/edr` does not exist, `amber-verify` and the recorder do not start, nothing is formatted or repaired. Checked on the target with a zero-filled disk. |
| Evidence partition full | The space reserve gives back three records' worth and the commit is retried once. The reserve frees blocks, not inodes: the 64 MiB disk has 2,048 inodes, so it runs out of inodes after about 1,000 events, and then the commit fails (`commits_failed`). |
| A record fails verification at boot | The console says `amber-verify: FAIL`, the recorder starts anyway, `/dev/edr/list` shows the failing status, and the AI reader refuses that record. |
| The decoy app attacks | Each attempt is refused by file permissions (`EACCES`) or by edr-mgr's secpol check (`EPERM`), and logged. See [security.md](security.md). |

If a phase-2 commit fails after phase 1 succeeded, the sequence number is still used up: the recorder advances it as soon as `event_N_pre.edr` exists, so the next event commits as N+1 and the chain continues from the phase-1 file. A host test (`tests/test_pipeline.c`) makes the store read-only between the two phases and checks this.
