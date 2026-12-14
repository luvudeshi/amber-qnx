# QNX features used by Amber

Every row below is something the code or the image really uses today. Paths link to the source. "How to see it" commands run on the target as root (`host/qemu/target.sh ssh '<command>'`) unless they say otherwise.

QNX version: QNX SDP 8.0 (QNX OS 8.0). Toolchain: `qcc -Vgcc_nto<arch>` from the SDP ([`Makefile`](../Makefile)). Target: QEMU x86_64 image built with `mkqnximage`.

## Real-time core

| QNX feature | Where | What it does here | How to see it |
|---|---|---|---|
| Timer delivering a pulse: `timer_create(CLOCK_MONOTONIC)` with `SIGEV_PULSE_INIT`, `timer_settime` | [`src/common/platform.c`](../src/common/platform.c): `plat_ticker_start()` | Wakes the recorder and the simulator every 10 ms. The pulse carries the loop's priority (63 for the recorder), so the woken thread runs at that priority. | `pidin -p edr-recorder` shows the thread blocked in `RECEIVE` between ticks; the heartbeat in the dashboard telemetry keeps counting |
| Private channel and side-channel connection: `ChannelCreate(_NTO_CHF_PRIVATE)`, `ConnectAttach(..., _NTO_SIDE_CHANNEL, ...)` | `platform.c`: `plat_ticker_start()` | A channel only the timer can reach; nothing else can send to the real-time loop | As above |
| `MsgReceivePulse()` | `platform.c`: `plat_ticker_wait()` | The loop blocks on the pulse instead of sleeping, so it never drifts | As above |
| `SCHED_FIFO` priorities (`pthread_setschedparam`) | `platform.c`: `plat_rt_setup()`; [`edr-recorder`](../src/edr-recorder/main.c) uses 63, [`vehicle-sim`](../src/vehicle-sim/main.c) 20 | The recorder preempts everything else Amber runs; 63 is the highest priority a non-root process may use by default | `pidin -f ab_pUVn` shows `63f` for edr-recorder |
| `SCHED_RR` | [`src/decoy-infotainment/main.c`](../src/decoy-infotainment/main.c): `main()`, burner thread | The decoy and its CPU burner run round-robin at priority 10 | `pidin -f ab_pUVn` shows `10r` for decoy-infotainment |
| `mlockall(MCL_CURRENT \| MCL_FUTURE)` and the `mem_lock` ability | `platform.c`: `plat_rt_setup()`; [`image/policy/amber.pol`](../image/policy/amber.pol): `allow edr_t self:ability { nonroot mem_lock }` | The recorder's memory is never paged or lazily mapped during a crash; a non-root process gets the right through secpol | The recorder's console start line has no `rt setup:` error |
| `ClockCycles()` and `SYSPAGE_ENTRY(qtime)->cycles_per_sec` | `platform.c`: `plat_now_ns()` | High-resolution clock for the phase-1 deadline check (on time or late against 100 ms) | Dashboard counters "Sealed on time (100 ms)" and "Late or failed"; `/data/edr/commit.log` `result=ON_TIME` |
| CPU affinity (runmask) | [`image/snippets/slm.amber`](../image/snippets/slm.amber): `<SLM:runmask>0x1</SLM:runmask>` for the recorder and the decoy; `on -C 0` in [`post_start.~90.amber`](../image/snippets/post_start.~90.amber) | Puts the recorder and the CPU-burning decoy on the same core, so the priority scheduler, not a spare core, is what protects the recorder | `pidin -p edr-recorder rmasks` shows `Runmask: 0x00000001`; `grep -A14 'name="amber-recorder"' build/vm/output/build/slm.cfg` on the host shows the runmask SLM was given |
| POSIX shared memory in `/dev/shmem`: `shm_open`, `mmap` | [`src/common/vehicle_bus.c`](../src/common/vehicle_bus.c): `vbus_open()` | The vehicle bus between the simulator and the recorder: lock-free sample ring plus a seqlock for the recorder status | `ls -l /dev/shmem/amber_vbus` shows `rw-rw----` `vsim vbus` |
| RAM-backed `/dev/shmem` as a per-boot marker | [`src/edr-recorder/main.c`](../src/edr-recorder/main.c): `ignition_cycle()` | A restarted recorder knows it is still the same ignition cycle; a power cycle clears the marker | `slay -9 edr-recorder`; SLM restarts it and the console shows `(restarted in the same boot)` |
| `ThreadCtl(_NTO_TCTL_RUNMASK)` | [`src/decoy-infotainment/main.c`](../src/decoy-infotainment/main.c): `burner()` | The decoy's CPU burner pins itself to CPU 0 (`-C`, default 0), the recorder's core, even when started by hand without SLM | `pidin -p decoy-infotainment rmasks` shows `Runmask: 0x00000001` on the burner thread |
| `signal` ability under secpol | [`image/policy/amber.pol`](../image/policy/amber.pol): no type is granted `signal`; [`src/decoy-infotainment/main.c`](../src/decoy-infotainment/main.c): `attack_kill()` | The decoy's `kill(edr-recorder, SIGKILL)` is refused with `EPERM` because `infot_t` lacks the ability | `slog2info -b decoy` shows `kill edr-recorder ... -> EPERM (blocked)`; `slog2info` shows `failed to use ability signal:9 as non-root` |

## Resource manager

| QNX feature | Where | What it does here | How to see it |
|---|---|---|---|
| Resource manager framework: `dispatch_create`, `iofunc_func_init`, `resmgr_context_alloc`, `resmgr_block`, `resmgr_handler` | [`src/edr-mgr/main.c`](../src/edr-mgr/main.c): `main()` | edr-mgr is a user-space server that owns the path `/dev/edr` | `ls -l /dev/edr`; `cat /dev/edr/list` |
| POSIX-layer helpers: `iofunc_attr_init`, `iofunc_open`, `iofunc_ocb_attach`, `iofunc_read_verify`, `iofunc_devctl_default`, custom OCB (`IOFUNC_OCB_T`), `_RESMGR_PTR`, `MsgReply` | `edr-mgr/main.c`: `edr_open()`, `edr_read()`, `read_dir()`, `edr_devctl()` | Directory and file semantics (`ls`, `cat`, `stat` with the real commit time), a snapshot per open, and every mutating call (`write`, `unlink`, `rename`, `chmod`, ...) answered with `EROFS` | `rm /dev/edr/1` and `echo x > /dev/edr/1` print "Read-only file system" |
| Custom `devctl` commands: `__DIOT` / `__DIOF` (`DCMD_EDR_ERASE`, `DCMD_EDR_INFO`), `devctl()` on the client | [`src/common/edr_mgr_api.h`](../src/common/edr_mgr_api.h); `edr-mgr/main.c`: `edr_devctl()`; [`src/edr-ctl/main.c`](../src/edr-ctl/main.c) | A typed control interface for record info and the guarded erase | `edr-ctl info`, `edr-ctl info 1` |
| Client credentials: `iofunc_client_info_ext(..., IOFUNC_CLIENTINFO_GETGROUPS)` | `edr-mgr/main.c`: `in_maint_group()`, `log_refusal()` | Checks the maintenance group for erase and records the client's euid in every denial | `slog2info -b edr_mgr` shows `pid`, `euid` and `type` on each `DENIED` line |

## Security policy (secpol)

| QNX feature | Where | What it does here | How to see it |
|---|---|---|---|
| Policy language: `type`, `attribute`, custom `class edr { read export erase }`, `derive_type`, `allow_attach`, `ability` rules | [`image/policy/amber.pol`](../image/policy/amber.pol) | One type per Amber program; a custom permission class only edr-mgr enforces; a derived type for edr-mgr after it drops privileges | `pidin -f ab_pUVn` shows `sim_t`, `edr_t`, `edrmgr_run_t`, `infot_t` |
| `secpolcompile` | [`image/build-image.sh`](../image/build-image.sh) (lint step) | The policy is compiled and checked before every image build | `secpolcompile -o /tmp/a.bin image/policy/amber.pol` in the build container |
| `mkqnximage --secpol=open --policy=...` and the secpolgenerate config | `image/build-image.sh`; [`image/snippets/data_files.amber`](../image/snippets/data_files.amber) | Platform types stay unrestricted (and are learned); every Amber type is `restricted`, held to exactly `amber.pol` | `cat /data/var/secpol/config`; `cat /dev/secpolgenerate/errors` lists what restricted types were refused |
| Running a process as a type: SLM `<SLM:type>` (through `SLMTYPE_P`), `on -T` | `image/snippets/slm.amber`; `post_start.~90.amber`; the demo commands in [`image/README.md`](../image/README.md) | Every Amber component starts in its own type and user | `on -T investigator_t -u qnxuser edr-ctl list` works; `on -T infot_t -u 1000:1000 cat /dev/edr/list` gives `EPERM` |
| `secpol_open`, `secpol_get_permission` for a custom class | `edr-mgr/main.c`: `main()` | Looks up `edr:read`, `edr:export`, `edr:erase` once; a missing permission is "always denied" | `slog2info -b edr_mgr` start-up line shows the policy id |
| `secpol_check_permission(&ctp->info, ...)` | `edr-mgr/main.c`: `check_perm()` | Checks the calling client's type (from the kernel's message info, not from the client) on every open, read and devctl | The decoy's `/dev/edr` attempts end in `EPERM`; `slog2info -b edr_mgr` shows `DENIED ... no edr:read` |
| `secpol_resmgr_attach()` | `edr-mgr/main.c`: `main()` | Attaches `/dev/edr` under the policy's `allow_attach` rule, as a non-root user | `ls -ld /dev/edr` |
| `secpol_transition_type()` | `edr-mgr/main.c`: `main()` | After attaching, edr-mgr moves to `edrmgr_run_t`, which has no `pathspace` or `settypeid` ability | `pidin -f ab_pUVn` shows `edrmgr_run_t`; the start-up line says `edrmgr_t -> edrmgr_run_t` |
| `secpol_type_id`, `secpol_get_type_name`, `secpol_get_policy_id` | `edr-mgr/main.c`: `main()`, `type_name()` | The object type for checks, and readable type names in the logs | `slog2info -b edr_mgr` |
| `procmgr_ability()` (deny and lock) | `edr-mgr/main.c`: `drop_abilities()` | Fallback when no policy is in force: edr-mgr denies and locks `pathspace`, `spawn`, `setuid` and other abilities it never needs | Only on a `SECPOL=no` image, which has not been tested on the target |

## Logging, startup and image

| QNX feature | Where | What it does here | How to see it |
|---|---|---|---|
| slogger2: `slog2_register`, `slog2f`, `slog2_set_default_buffer` | `edr-mgr/main.c`: `main()`, `log_refusal()`; `decoy-infotainment/main.c`: `report()` | edr-mgr has two buffers (`edr_mgr` for start-up and erases, `denials` rate-limited); the decoy logs every attempt | `slog2info -b edr_mgr`; `slog2info -b decoy`; the dashboard's tamper panel reads these lines |
| SLM (System Launch and Monitor) | [`image/snippets/slm.amber`](../image/snippets/slm.amber) | Start order with dependencies and `waitfor` (evidence disk mounted, boot check done, shm object, `pubkey`, `/dev/edr`), restart on failure, explicit user, groups, type, priority and runmask per component | `slay vehicle-sim` and watch it come back; the console shows `amber-verify: PASS` before the recorder starts |
| `mkqnximage` with local snippets | [`image/build-image.sh`](../image/build-image.sh); [`image/snippets/`](../image/snippets/) | Builds the whole bootable QEMU image: service accounts, binaries in `/system/bin`, the evidence disk mount, SLM config, policy | `image/build-image.sh` ends with its own checklist (`ok ...` lines) |
| Power-Safe filesystem (fs-qnx6) | `/data/edr` on the evidence disk; [`src/common/edr_store.c`](../src/common/edr_store.c): `write_replace()`, `fsync_dir()` | Copy-on-write snapshots plus `fsync` and atomic `rename` give all-or-nothing records | The plug-pull campaign, see [power-safety.md](power-safety.md) |
| Raw `sync=mandatory` qnx6 evidence disk (`mkqnx6fs -I crc32`, `icheck=enable`) | [`host/qemu/run.sh`](../host/qemu/run.sh) (`EDR_DRIVE`); [`host/qemu/provision-edr-disk.sh`](../host/qemu/provision-edr-disk.sh) (the one-time `mkqnx6fs`); [`image/snippets/system_files.amber`](../image/snippets/system_files.amber): `amber-edr-mount`, `amber-edr-check`, `amber-recorder-start`; [`image/snippets/slm.amber`](../image/snippets/slm.amber): component `amber-edr-disk` | `/data/edr` on its own raw disk that fs-qnx6 requires to honour cache flushes; checked with `chkqnx6fs` and mounted before anything opens it, never formatted at boot | `df -g /data/edr` on the target (`/dev/hd1`, `Type qnx6`, `Option: sync=mandatory,icheck=enable`); the console's `amber-edr-disk:` lines |
| `on` utility | `post_start.~90.amber`; the demo in `image/README.md` | Starts a program as a user, type, priority and CPU (`-u`, `-T`, `-p`, `-C`) | `on -T edrmaint_t -u edrtech edr-ctl erase 1` gives `EPERM` (locked) |
| `pidin` | Observation only | Shows each process's user, priority and policy, and secpol type | `pidin -f ab_pUVn` |

## Not used

So nobody has to guess: Amber does not use HAM, adaptive partitioning, QNX hypervisor, Screen or io-sock beyond the simulator's plain TCP socket.
