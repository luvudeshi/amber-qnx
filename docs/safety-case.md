# Safety case sketch

**This is an argument sketch, not a certified work product.** Amber makes no ASIL claim and has not been through an ISO 26262 process: no item definition was reviewed, no hazard analysis was rated for severity, exposure and controllability, and nothing here was assessed independently. It lays out what can go wrong with a crash recorder, what Amber does about each hazard, where that lives in the code, what evidence exists, and what is left open. Every mechanism below names a file and a function or config line, so each claim can be checked with `grep`.

An event data recorder (EDR) is not a safety function in the sense of ISO 26262: it does not steer, brake or fire an airbag. Its job is evidence: after a crash, the record must exist, be complete as far as power allowed, and be trustworthy. The hazards are therefore about losing or falsifying evidence, and about the recorder interfering with, or being interfered with by, the rest of the ECU.

## Hazards

| ID | Hazard | Example cause |
|---|---|---|
| H1 | A crash happens and no record is kept | The recorder misses the trigger, is starved of CPU, has crashed, or the power dies before the record is durable |
| H2 | A corrupt or forged record is accepted as genuine | A torn write after a power cut, a bit flip, an edited record, a re-signed chain |
| H3 | Evidence of a deployment-level crash is erased | A compromised app deletes the file; an erase is used on a locked event |
| H4 | A record is made when no crash happened | Hard braking or a pothole crosses the trigger; someone injects a fake crash |
| H5 | The recorder is starved or stopped by another process | A CPU-hungry app on the same core, paging, a kill signal |

## Safety goals

- **SG1.** When the Part 563 trigger is met, a sealed pre-crash record is durable within the 100 ms phase-1 deadline, and a power cut never leaves a corrupt record (H1).
- **SG2.** Any record whose data, hash, signature, chain link or signing key is wrong is reported as failed, never as a pass (H2).
- **SG3.** A locked event cannot be erased, and nothing outside the recorder can write the evidence store (H3).
- **SG4.** Braking and road shocks below the Part 563 threshold do not trigger a record (H4).
- **SG5.** No other process can delay the recorder's 10 ms loop, take its memory or kill it (H5).

## Mechanisms mapped to code

| Goal | Mechanism | Where |
|---|---|---|
| SG1 | Two-phase commit: `event_N_pre.edr` at the trigger, `event_N_full.edr` after the pulse, on one hash chain | [`recorder.c`](../src/common/recorder.c): `recorder_feed()`, `recorder_commit()` |
| SG1 | Crash-safe write: `.tmp`, `fsync`, atomic `rename`, directory `fsync`; never overwrite (`EEXIST`) | [`edr_store.c`](../src/common/edr_store.c): `write_replace()`, `fsync_dir()` |
| SG1 | Raw evidence disk, fs-qnx6 mounted `sync=mandatory,icheck=enable`, checked with `chkqnx6fs` before mount | [`system_files.amber`](../image/snippets/system_files.amber): `amber-edr-mount`, `amber-edr-check` |
| SG1 | Deadline clock started before the ring freeze; each phase-1 commit counted on time or late | [`edr-recorder/main.c`](../src/edr-recorder/main.c): `commits_on_time`, `commits_late`; `EDR_PHASE1_DEADLINE_MS` |
| SG1 | Space reserve released on `ENOSPC`, so the next record still fits | `edr_store.c`: `edr_store_reserve()` |
| SG2 | BLAKE2b hash chain over every file, EdDSA signature per file, pinned public key | [`edr_record.c`](../src/common/edr_record.c): `edr_record_seal()`, `edr_record_check()` |
| SG2 | Boot check removes interrupted commits and verifies every file and link before the recorder starts | [`slm.amber`](../image/snippets/slm.amber): `amber-verify`; [`edr-verify/main.c`](../src/edr-verify/main.c) |
| SG2 | edr-mgr builds `/dev/edr/list` from a full verification; the AI reader refuses unverified records | [`edr-mgr/main.c`](../src/edr-mgr/main.c); [`host/edr-reader/`](../host/edr-reader/) |
| SG3 | Store is `edr:edr` 0750, files 0440, key 0400; only the recorder's user writes | [`edr-recorder/main.c`](../src/edr-recorder/main.c): `umask(027)`; [image/README.md](../image/README.md) |
| SG3 | `/dev/edr` is read-only (`EROFS` for every write); erase needs `edr:erase`, the maintenance group, `-E`, and an unlocked event, and leaves a tombstone | `edr-mgr/main.c`: `edr_devctl()`, `check_perm()`; [`amber.pol`](../image/policy/amber.pol): `class edr` |
| SG3 | Events at or above 25 km/h delta-V are flagged `AIRBAG` and `LOCKED` | `recorder.c`: `finalize()` |
| SG4 | Trigger at 8 km/h within 150 ms (Part 563), recomputed from the last 15 increments; 1 s hold-off | [`crash_detect.c`](../src/common/crash_detect.c): `crash_detect_feed()`; `RECORDER_HOLDOFF_SAMPLES` |
| SG5 | See freedom from interference below | |

## Freedom from interference

ISO 26262-6 (software architecture) and Part 9 (dependent failures) ask that a lower-integrity element cannot corrupt a higher one in space, in time, or through the data it exchanges. Amber's argument, with the decoy infotainment app as the interfering element on the same ECU:

**Spatial.** Each Amber program runs as its own user and its own secpol type (`sim_t`, `edr_t`, `edrmgr_t`/`edrmgr_run_t`, `infot_t`), set by SLM ([`slm.amber`](../image/snippets/slm.amber)). Every Amber type is `restricted` in the secpolgenerate config, so it gets exactly the rules in [`amber.pol`](../image/policy/amber.pol) and nothing else. The decoy is in none of the evidence groups, so its direct attacks on `/data/edr`, the key and the bus fail with `EACCES`. The recorder's memory is locked (`mlockall`) and private; the only shared memory is the vehicle bus.

**Temporal.** The recorder runs at `SCHED_FIFO` 63, above everything else Amber runs, woken by a timer pulse on a private channel every 10 ms ([`platform.c`](../src/common/platform.c): `plat_ticker_start()`, `plat_rt_setup()`). The recorder and the decoy's CPU burner are deliberately pinned to the same core (`<SLM:runmask>0x1</SLM:runmask>` for both, plus `ThreadCtl(_NTO_TCTL_RUNMASK)` in the burner), so the priority scheduler, not a spare core, is what protects the recorder. The decoy cannot kill the recorder: `infot_t` has no `signal` ability, and the attempt fails with `EPERM`. The recorder counts phase-1 commits as on time or late, and every 10 ms tick as on time, late (ready but not given the CPU within one period) or missed (still busy with its own commit); the vehicle bus counts samples lost to a stall longer than the 256-sample ring (`samples_overrun`).

**Communication.** The vehicle bus has one writer per part: the simulator writes the sample ring with release/acquire ordering, the recorder writes its status under a seqlock, and nobody blocks on the other ([`vehicle_bus.c`](../src/common/vehicle_bus.c)). The evidence leaves the recorder only through files that are hashed and signed. Readers reach it only through `/dev/edr`, which is read-only and checks each request with `secpol_check_permission()` against the type the kernel reports for the client, so a client cannot claim to be someone else.

## Evidence

- **Power cuts.** 110 cuts in the middle of a frontal crash on the raw evidence disk, in four published campaigns on the open image: 0 corrupt, 77 full, 33 phase-1 only, 0 absent; every one of the 94 logged phase-1 verdicts on time, none late. [power-safety.md](power-safety.md#results), [evidence/](evidence/).
- **Tampering.** The decoy's attempts, repeated every 5 s, are all refused and logged: on the hardened image 153 of 153 attempts of 11 kinds, including a write to the recorder program (read-only QTD `/system`) and a copied payload (pathtrust). [security.md](security.md#the-decoys-attempts-and-why-each-one-fails).
- **Same-core hog, with a negative control.** With CPU 0 fully loaded at priority 10 (the decoy's burner and a second 100 % burner), the recorder recorded 10 of 10 crashes, phase 1 on time, no sample lost, and 8 of 17,795 ticks late, all in two crashes where the simulator, above the load, was late too. With the recorder moved below the load: 0 of 10 crashes recorded and 16,003 late ticks. [evidence/rt-control](evidence/rt-control/).
- **Host tests** (`make HOST=1 test`): record sealing and checks, the store's commit protocol and interrupted commits, the trigger and time zero, the trigger conformance matrix, and an end-to-end pipeline that makes the store read-only between the phases. [`tests/`](../tests/).

## Residual risks

- **A tombstone needs no key.** Record format 3 binds a tombstone's flags, so a locked record cannot be turned into one, the store check fails a phase-1 tombstone unless phase 2 was tombstoned first (so the unlocked phase-1 file of a locked event cannot be erased either), and edr-mgr refuses to erase an incomplete event; but a writer of the store can still tombstone an unlocked record without edr-mgr, and the tombstone does not say who erased it.
- **The signing key sits on the store.** On the open image whoever gets uid `edr`, root or the disk can re-sign the chain. The hardened image pins the public key in its signed `/system`, so a replaced key fails, but a stolen private key still signs records that pass. A production system would keep the private key in hardware.
- **A cut-off tail is not detected.** Deleting the newest event looks like a power cut; catching it needs a counter kept outside the store.
- **Open-mode secpol on the open image.** Platform and login types are unrestricted there; POSIX groups on `/dev/edr` are the second gate. The hardened image runs secure mode with a platform policy learned from the demo paths, so a path that was not exercised may be refused, and the IFS it starts from is not verified (no secure boot in QEMU). [security.md](security.md#hardened-profile).
- **Root is trusted**, and the platform's `dumper` could write a core of a crashed recorder, with its key, to `/data/var/dumper`.
- **The cut inside the phase-1 commit was not hit on the target.** That branch is covered by host tests only.
- **QEMU's `kill -9` is a clean power cut.** It does not model brown-outs, torn sectors or a disk that lies about flushing.
- **Simulated car, QEMU only.** The simulator's command port is unauthenticated, so anyone who can reach it can inject a crash (H4). No real hardware or real vehicle bus.
- **A restarted recorder misses what happens during its restart.** SLM restarts it and the chain continues, but a crash in that gap is not recorded.
