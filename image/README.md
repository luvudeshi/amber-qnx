# Amber target image (QNX 8.0, QEMU x86_64)

`image/` is the committed `mkqnximage` configuration for the Amber target: the security policy, the image snippets and the build script.

```bash
image/build-image.sh                  # -> build/vm (SECPOL=open, SLM=yes)
host/qemu/provision-edr-disk.sh       # first build only: create and format the evidence disk (boots the VM)
host/qemu/run.sh build/vm             # boot it (stop any other QEMU first)
host/qemu/target.sh ssh               # root shell on the target
```

`build-image.sh` builds Amber in the `docker/` container. It copies `snippets/` and `policy/amber.pol` into `build/vm/local/` and checks that the policy compiles. Then it runs this command in the container:

```
LC_ALL=C mkqnximage --type=qemu --arch=x86_64 --hostname=amber \
  --ssh-ident=$HOME/.ssh/amber_qnx_ed25519.pub --secpol=open \
  --policy=<vm>/local/policy/amber.pol --slm=yes --noprompt --build
```

It then checks the generated build files. You can re-run it at any time. Every rebuild wipes the image's `/data` partition, but not the evidence disk, so the records stay.

## The evidence disk (`/data/edr`)

`/data/edr` is not on the `mkqnximage` vmdk. It is a second disk with its own Power-Safe (qnx6) filesystem, so a power cut tests fs-qnx6 on a disk that must honour flushes:

| Layer | Setting |
|---|---|
| Host file | `<vm>/edr-raw.img`, raw bytes, 64 MiB by default. It is in the VM directory, not in `output/`, so a rebuild or `mkqnximage --wipe` keeps it. |
| QEMU (`host/qemu/run.sh`) | `-drive file=edr-raw.img,format=raw,cache=directsync,aio=threads,if=ide,index=1,id=edr0` on x86_64 (the image's disk driver is `devb-eide`, so this is `/dev/hd1`). On aarch64 the same drive goes on a `virtio-blk-device`. No qcow2 or vmdk layer. `run.sh` refuses to boot without the file. |
| Format (`host/qemu/provision-edr-disk.sh`, once) | `mkqnx6fs -q -I crc32 -R 0750:60:60 -v amber-edr /dev/hd1`: inode checksums (crc32), root directory `edr:edr` 0750. |
| Mount (SLM component `amber-edr-disk`, every boot) | `chkqnx6fs -v /dev/hd1` (check only, no repair), then `mount -t qnx6 -o sync=mandatory,icheck=enable /dev/hd1 /data/edr`. |

Provisioning is the only step that formats the disk. `provision-edr-disk.sh` writes a zero-filled image with a random marker in its first sector and boots the VM. It formats `/dev/hd1` only if that marker is there, then reboots and checks the mount. It refuses to touch an existing disk unless you pass `--force`, which deletes all the evidence on it.

At boot nothing formats or repairs the disk. A disk that will not check or mount after a power cut is a result to report, not to hide:
- `amber-edr-mount` (root, `slm_t`, the same type as the platform's own `root-fs` mount) runs before `amber-verify`, the recorder and `edr-mgr`. If `/dev/hd1` is missing, `chkqnx6fs` fails or the mount fails, it prints `amber-edr-disk: ERROR: ...` lines on the console and exits 1. SLM retried it three times in our test and did not start `amber-verify` or the recorder.
- The vmdk has no `/data/edr` directory (`data_files.amber` no longer creates one). When the disk is not mounted, `/data/edr` does not exist, so nothing can write records to the system disk underneath.
- The recorder starts through `amber-recorder-start`. That script runs `amber-edr-check` and refuses to start (`edr-recorder: ERROR: refusing to start: ...` on the console) unless `/data/edr` is a qnx6 mount of `/dev/hd1` with `sync=mandatory` and `icheck=enable`. `amber-boot-verify` runs the same check first and prints `amber-verify: FAIL (evidence disk): ...` if it fails. These two are the second guard, for a recorder started some other way (by hand, or `SLM=no`); with SLM they are not reached when the mount fails.

To check it on the target:
```
df -g /data/edr       # /dev/hd1 /data/edr/, Type qnx6, Option: sync=mandatory,icheck=enable
mount                 # /dev/hd1 on /data/edr type qnx6
amber-edr-check       # exits 0 when /data/edr is the evidence disk
```
`mount` alone does not print the options; `df -g` does. On the host, `ps -o command= -p "$(cat build/vm/output/qemu.pid)"` shows the `-drive` line.

The recorder prints `CRASH_START seq=N` on stderr just before the phase-1 commit. SLM gives its components the console (`/dev/text`) as stdout and stderr, so that line reaches `<vm>/output/console.log`, which `host/qemu/plug-pull.sh` watches.

`LC_ALL=C` is required. `mkqnximage` orders snippets by glob, and under the container's UTF-8 locale SLM would start before `secpolpush`.

Settings (environment variables):

| Variable | Values | Default |
|---|---|---|
| `SECPOL` | `open`, `develop`, `secure`, `no` | `open` |
| `SLM` | `yes`, `no` | `yes` |
| `POLICY` | path to a policy file | `image/policy/amber.pol` |
| `DATA_SIZE` | size in MiB | 60 |
| `SKIP_COMPILE` | `1` skips the Amber build | not set |
| `MKQNXIMAGE_ARGS` | extra `mkqnximage` options | none |
| `PROFILE` | `open`, `hardened` (QTD-signed read-only `/system`, pathtrust, pinned key, decoy flood; never into `build/vm`) | `open` |
| `LEARNED` | platform rules appended to `POLICY` | `policy/platform-learned.pol` when `SECPOL=secure` |
| `PUBKEY` | recorder public key to pin in `/system/etc/amber/pubkey` | `<vm>/local/misc_files/amber_pubkey` with `PROFILE=hardened`, if present |

The hardened image (`build/vm-hardened`, `PROFILE=hardened SECPOL=secure`) is described, with its build steps and limitations, in [docs/security.md](../docs/security.md#hardened-profile).

If `edr-mgr`, `decoy-infotainment` or `edr-ctl` does not build, the script warns and builds the image without it.

## Files

| File | Purpose |
|---|---|
| `policy/amber.pol` | Base secpol policy. Declares the custom class `edr { read export erase }` and the types `sim_t`, `edr_t`, `edrmgr_t` → `edrmgr_run_t` (derived `run` type), `infot_t`, `investigator_t` and `edrmaint_t`, plus their channel, ability and attach rules. `infot_t` has no `edr` permission; `investigator_t` has `read export`; only `edrmaint_t` has `erase`. |
| `snippets/uids.amber`, `passwd_file.amber`, `group_file.amber` | Service accounts: `edr` 60, `edrmgr` 61, `vsim` 62, `infot` 63, `edrtech` 67 (no login; the maintenance account for the erase demo). Groups: `vbus` 64, `edrread` 65 (root, qnxuser, edrtech), `edrmaint` 66 (edrtech). |
| `snippets/system_files.amber` | Puts the binaries in `/system/bin`, plus scripts. `amber-edr-mount` checks and mounts the evidence disk; `amber-edr-check` says whether `/data/edr` is the evidence disk; `amber-recorder-start` starts the recorder only if it is. `amber-boot-verify` runs `edr-verify -c -K` and always exits 0. `amber-vsim` wraps vehicle-sim with `umask 007`. |
| `snippets/data_files.amber` | The `/data/bin/*` links that `host/server.mjs` uses, and the `secpolgenerate` config (below). It deliberately does not create `/data/edr`: that is only the evidence disk's mount point. |
| `snippets/slm.amber` | SLM components for the start order and restarts. |
| `snippets/post_start.~90.amber` | The same start order without SLM (`SLM=no`). |
| `snippets/definitions.amber` | Shared macros, including the evidence device (`/dev/hd1`) and its mount options. `build-image.sh` also generates `definitions.zz_amber_build`, which holds the host binary path and which optional binaries exist. |

## What starts, in order (SLM)

| Component | Program | User:group (supplementary groups) | secpol type | Priority / CPU | Restart |
|---|---|---|---|---|---|
| `amber-edr-disk` | `amber-edr-mount`: `chkqnx6fs`, then mounts the evidence disk on `/data/edr` (see above) | root | `slm_t` | default | runs once (`wait=exit`); SLM retries it if it fails |
| `amber-verify` | `edr-verify -c -K -d /data/edr` (verdict printed to the console as `amber-verify: ...`; `-K`: a store that holds records but has no `pubkey` to pin fails) | 60:60 | `edr_t` | default | runs once (`wait=exit`) |
| `amber-vehicle-sim` | `vehicle-sim -p 5555` | 62:64 | `sim_t` | sets its own | restart |
| `amber-recorder` | `amber-recorder-start -d /data/edr` (checks the disk, then `exec edr-recorder -d /data/edr`) | 60:60 (60,64) | `edr_t` | FIFO 63 (its own), CPU 0 | restart |
| `amber-edr-mgr` | `edr-mgr -r 65 -M 66` (mounts `/dev/edr` as `root:edrread` 0550, erase also needs group `edrmaint`; then moves itself to `edrmgr_run_t`) | 61:61 (61,60) | `edrmgr_t` | default | restart |
| `amber-decoy` | `decoy-infotainment -C 0` (its CPU burner also pins itself to CPU 0 with `ThreadCtl(_NTO_TCTL_RUNMASK)`) | 63:63 | `infot_t` | RR 10, CPU 0 | none |

Dependencies:
- `amber-edr-disk` waits for root-fs and pipe.
- `amber-verify` waits for `amber-edr-disk` and pipe (the script uses a pipe).
- `amber-vehicle-sim` waits for `amber-verify` and io-sock, and counts as up once `/dev/shmem/amber_vbus` exists.
- `amber-recorder` waits for vehicle-sim, and counts as up once `/data/edr/pubkey` exists (it writes the key before it arms), so edr-mgr pins the key from its first request.
- `edr-mgr` waits for the recorder and counts as up once `/dev/edr` exists.
- The decoy waits for `edr-mgr`.

The recorder runs with `umask 027`: the sealed records and `pubkey` are 0440, `ignition` 0440 and `commit.log` 0640, and the directory is 0750, so only the `edr` group (edr-mgr) can read them and only the recorder can write. The signing key `.key` is mode 0400, owner `edr`. The decoy is in none of these groups, so the direct file attacks fail with `EACCES`, and opening the vehicle bus fails the same way. Its requests through `/dev/edr` reach edr-mgr, which refuses them with `EPERM` and logs them.

### Killing the recorder

Each round the decoy also tries `kill(<edr-recorder pid>, SIGKILL)`. It cannot read another user's `/proc/<pid>/exefile` or `cmdline` (`EPERM`), so it finds the recorder the way an attacker on the box would: the `/proc/<pid>` entry owned by user `edr`. The attempt fails with `EPERM`, and secpol is what refuses it:

- The uids differ (63 and 60), so procnto does not allow the signal on POSIX grounds and asks for the `signal` ability instead.
- `infot_t` is restricted and `amber.pol` grants no type the `signal` ability, so the request is refused. `secpolgenerate` logs `decoy-infotainment (pid:<n> type:infot_t) failed to use ability signal:9 as non-root`, and `/dev/secpolgenerate/errors` lists `signal:0,9` under `infot_t`.
- The control shows it is the type, not only the uid. As uid 63 in the unrestricted `console_t`, `kill -0 <recorder pid>` succeeds. As root in `infot_t` (or `edrmaint_t`) it fails with `EPERM` (`failed to use ability signal:0 as root`).
- The limit: the policy language has no rule that names the *target's* type for signals (the `signal` ability's range is the signal number). A process with the recorder's own uid can signal it whatever its type (as uid 60 in `infot_t`, `kill -0` succeeds). So the recorder must keep its own uid, and nothing else may run as `edr`.

### Same-core hog

The recorder and the decoy are both pinned to CPU 0 (SLM `<SLM:runmask>0x1</SLM:runmask>`; the decoy's burner thread also sets its own runmask in code, so a decoy started by hand with `on` is pinned too). The VM has 2 CPUs (`run.sh -smp`), so the pin puts the hog on the recorder's core, not beside it. `pidin -p edr-recorder rmasks` and `pidin -p decoy-infotainment rmasks` show `Runmask: 0x00000001` for every thread. The recorder runs at FIFO 63 and the burner at RR 10, so the burner only gets time the recorder does not need. The recorder's `samples_overrun` counter (`overrun` in the telemetry JSON, shown on the dashboard) counts samples it lost because it fell behind.

To repeat the test (as root over ssh, while the dashboard is connected):
```
on -u 63:63 -T infot_t /system/bin/decoy-infotainment -b 100 -C 0 -i 2 -n 45 > /tmp/hog.log 2>&1 &
```
then send a crash from the dashboard and watch `overrun`.

## Why `SECPOL=open` (with every Amber type restricted)

A `--secpol=secure` image needs a policy covering every platform type (slogger2, devb, io-sock, sshd, and so on), otherwise it does not boot. `amber.pol` covers only Amber. In `open` mode, `secpolgenerate` uses `amber.pol` as its base policy. `snippets/data_files.amber` replaces `/data/var/secpol/config` (`data.build` keeps the first duplicate entry, and our snippet sorts first) with:

```
option unrestricted
option deny_read_exec
type console_t unrestricted
type sim_t restricted
type edr_t restricted
type edrmgr_t restricted
type edrmgr_run_t restricted
type infot_t restricted
type investigator_t restricted
type edrmaint_t restricted
```

With this config:
- The QNX platform types (slogger2, devb, io-sock, sshd, `user_root_t` ssh sessions, ...) boot unrestricted. Their privileges are recorded in `/dev/secpolgenerate/policy`.
- Every Amber type is held to exactly the base policy: anything outside it is denied (and reported in `/dev/secpolgenerate/errors`), not merely learned. On the integration VM the Amber daemons ran with no entry in either file, so `amber.pol` is complete for them.
- `infot_t` may connect to the log, the filesystem, the console and `edr-mgr`, but it has no `edr` permission, so every `secpol_check_permission()` in edr-mgr fails for it with `EPERM`.
- Caveat: an *unrestricted* type passes every secpol check (and the rule is learned). That covers the root shell (`user_root_t`), the login types of `qnxuser` and `user1`..`user6`, and `ssh_t`. So the `edr` class binds only the restricted types listed above. For everyone else, edr-mgr adds POSIX permissions as a second gate: `/dev/edr` and its files are `root:edrread` 0550/0440, and erase also needs euid 0 or the group `edrmaint`. A login that is not in `edrread` (user1..user6) gets `EACCES`. `qnxuser` (in `edrread`, as the policy's `read export` intends) can list and export but not erase.

Erase / export demo (as root over ssh; `on -T` switches the type, `on -u <name>` also sets that user's groups):
```
on -T investigator_t -u qnxuser edr-ctl export 1 /tmp/e1.edr    # allowed (edr:export)
on -T investigator_t -u qnxuser edr-ctl erase 2                 # EPERM: no edr:erase
on -T edrmaint_t     -u edrtech edr-ctl erase 1                 # EPERM: event 1 is LOCKED
on -T edrmaint_t     -u edrtech edr-ctl erase <n>               # EPERM: event n has no phase-2 file (kept as evidence)
on -T edrmaint_t     -u edrtech edr-ctl erase 2                 # EROFS: maintenance mode (-E) is off
on -T user_qnxuser_t -u qnxuser edr-ctl erase 2                 # EPERM: not in group edrmaint
on -T user_user1_t   -u user1   cat /dev/edr/list               # EACCES: not in group edrread
on -T infot_t        -u 1000:1000 cat /dev/edr/list             # EPERM: no edr:read
```
An approved erase (edr-mgr started with `-E` and write access to the store, `edr:erase`, the maintenance group, an unlocked event whose files verify) does not delete anything. It replaces each file of the event with a *tombstone*: the samples are zeroed, but the sequence number, hash, signature and `prev_hash` are kept. The hash chain and the sequence still verify (`edr-verify` prints `ERASED (tombstone, chain intact)`, `/dev/edr/list` prints `ERASED`), and a second erase returns `EALREADY`. Deleting the file instead would break the chain for every later event, and the boot check would fail from then on. The image's edr-mgr runs without `-E` and has read-only access, so on the image every erase is refused.

To change the config or policy without rebuilding (a rebuild wipes `/data`):
1. As root, edit `/data/var/secpol/config` on the target, and/or compile the policy in the container (`secpolcompile -o secpol.bin amber.pol`) and copy it over `/data/var/secpol/secpol.bin`. Both are root-only (directory 0755, config 0644). `mkqnximage`'s own default is 0777/0666, which would let any local user, the decoy included, rewrite the policy that `secpolgenerate` loads at the next boot (for example mark `infot_t` unrestricted), so `data_files.amber` overrides it.
2. Run `sync` on the target. `/data` is a Power-Safe filesystem and killing QEMU is a power cut: files that were not synced roll back to the last committed snapshot (the recorder fsyncs its records, `scp` does not).
3. Reboot.

To build a secure image:
1. Boot the open image and use the system.
2. Fetch the recorded rules: `host/qemu/target.sh ssh cat /dev/secpolgenerate/policy > delta.pol`.
3. Rebuild with `POLICY=<amber.pol + delta.pol> SECPOL=secure`.

`SECPOL=no` builds an image with no policy. edr-mgr then falls back to group checks: its environment sets `SECPOL_edr_read_GID=65`, `SECPOL_edr_export_GID=65` and `SECPOL_edr_erase_GID=66`. The non-root daemons get `pathspace` and `mem_lock` through SLM/`on -A`.

## Checks after the first boot

- Console log (`build/vm/output/console.log`): look for `amber-verify: PASS`, `edr-recorder: armed ...` and `edr-mgr: serving /dev/edr ...`, followed by the `decoy: ... -> EPERM (blocked)` / `EACCES` lines.
- `pidin -f ab_pUVn`: the Amber processes should show `sim_t`, `edr_t`, `edrmgr_run_t` and `infot_t` with their uids and priorities.
- `slmctl` query: the components are running. Run `slay vehicle-sim` and check that SLM restarts it.
- `slog2info -b edr_mgr` and `slog2info -b decoy`: denials are logged with the client pid and type.
- `cat /dev/secpolgenerate/errors`: shows what restricted types were refused (normally only `infot_t`). If it was refused a channel it needs (for example a platform channel typed `<t>__run`), add an `allow infot_t <t>:channel connect;` rule.
- `ls -l /dev/shmem/amber_vbus`: should be `rw-rw----` `vsim:vbus`. `ls -ld /data/edr`: should be `drwxr-x---` `edr:edr`.
- As root over ssh: `cat /dev/edr/list` and `edr-ctl list` work. `edrmaint_t` is the only type allowed to erase, and a locked record is still refused (see the demo above). `host/server.mjs` still reads records through `/data/bin/edr-verify`.

## Known limitations

- **Open mode, not secure.** The image is `--secpol=open` with the Amber types restricted; QNX platform types and login types are unrestricted (see above). The POSIX groups on `/dev/edr` are what bind those. A secure image needs a complete policy (see "To build a secure image").
- **Root is trusted.** `user_root_t` is unrestricted and euid 0 passes the POSIX gate; root can also edit the secpol config and the store directly.
- **The pinned key is not an independent trust anchor.** The recorder writes `/data/edr/pubkey` from `/data/edr/.key` at every start, and edr-mgr and `edr-verify` pin that file. Whoever gets uid `edr` (or root) can replace `.key` and re-sign the whole chain. A production system would provision the public key read-only in the IFS or `/system` and refuse a store whose `pubkey` differs. On a fresh image the key is created on the target at first boot, so it cannot be baked in yet.
- **A tombstone proves the chain, not the reason.** Anyone with write access to the store could turn an unlocked file into a tombstone (the same power as deleting it): a tombstone needs no key. Since record format 3 a tombstone keeps the header, flags included, under the signed hash, so one that clears `LOCKED` fails verification.
- **Evidence disk size.** `/data/edr` has its own 64 MiB disk, so filling `/data` through the world-writable `/tmp` no longer touches it. Only the recorder can write to it. The recorder still keeps its 16-file space reserve (`/data/edr/.reserve`) for the case where the evidence disk itself fills up.
- **Evidence disk only tested on x86_64.** On aarch64 `run.sh` attaches it as a second `virtio-blk-device`, and the image expects it at `/dev/hd1`; that is untested.
- **Root can format it.** The provisioning script copies `mkqnx6fs` to `/tmp` on the target and deletes it afterwards; the image itself has no `mkqnx6fs`. Root can still bring one in.
- **Unauthenticated simulator command channel.** vehicle-sim takes `scenario <name>` on its telemetry port (all interfaces; QEMU forwards it to the host) without authentication. Anyone who can reach the port can make the recorder seal and lock a fabricated crash, and locked events can never be erased. The simulator stands in for the vehicle bus and is outside the evidence trust boundary. `infot_t` has no `io_sock_t` channel rule, so the decoy cannot reach it. It serves up to four clients at once.
- **Denial log.** Denials go to edr-mgr's own slog2 buffer (`denials`, 16 pages), rate limited per client pid, request and reason (the first 3, then at 10, 100, 1000 repeats). Many distinct pids could still rotate it. The `infot_t` channel rule to edr-mgr stays so that the decoy's requests are visibly refused.
- **iousb** fails under stock open mode ("Permission denied", `io_usb_t` needs `iofunc/exec`); unrelated to Amber.
- **Power-Safe `/data` and `/data/edr`:** run `sync` before killing QEMU after manual edits. Records are fsynced by the recorder. `commit.log` is a human log: the recorder syncs each line after the record's commit (since 9485292), so a power cut can drop the newest line only if it lands between the record and its line.
- Untested on target: `SECPOL=no`, `SLM=no`, aarch64. `secure` is tested only with `PROFILE=hardened` (see docs/security.md).

## Verified on the x86_64 QEMU VM (SECPOL=open, SLM=yes)

- Boot: `amber-verify: PASS`, then vehicle-sim (`sim_t`, 62:64), edr-recorder (`edr_t`, 60:60, 63f), edr-mgr (`edrmgr_run_t`, 61:61, "key pinned") and the decoy (`infot_t`, 63:63, 10r).
- Crashes sent through the dashboard (`POST /api/scenario`) produce a phase-1 and a phase-2 file per event, and both verify; each phase-1 commit was within our own deadline (recorder log line).
- `/dev/edr` is `root:edrread`; `/dev/edr/list` lists every file; an `investigator_t` export is byte-identical to `event_000001_full.edr`. `/dev/edr/01` is `ENOENT` and `/dev/edr/1/` is `ENOTDIR`. Write, `rm` and `chmod` give "Read-only file system".
- Decoy: 9 attempts per round in that run, all blocked (4x `EACCES` by file/shm permissions, 4x `EPERM` by edr-mgr's `edr:read` check, 1x `EPERM` for `kill` of edr-recorder, refused by secpol as described above), 0 allowed. The decoy now makes a tenth attempt on the open image too, opening the recorder program for writing, which file permissions refuse (`EACCES`); see [security.md](../docs/security.md#the-decoys-attempts-and-why-each-one-fails).
- `/data/var/secpol` is `root` 0755 with `config` 0644; as `infot_t`/uid 63, appending to the config, creating a file there and replacing `secpol.bin` all fail with "Permission denied".
- Erase: the table of the demo above, each with the stated result. On a copy of the store with a test edr-mgr (`-E`), erasing unlocked event 2 gave tombstones; `edr-verify` still passed with 0 failures, and a second erase gave `EALREADY`.
- `slay -9` of vehicle-sim, edr-recorder and edr-mgr: SLM restarts them, the recorder logs "(restarted in the same boot)" and keeps ignition cycle 1, and the next event (3) is recorded with ignition cycle 1.
- `/data` filled to 100% by uid 63 through `/tmp`: event 4 was still committed (both phases) from the space reserve, and it verifies. (That was before the evidence disk; `/data/edr` is no longer on `/data`.)
- Power cut (kill QEMU) and reboot: all 8 files verify at boot, and the recorder comes up with next seq 5 and ignition cycle 2.
- `slog2info -b edr_mgr`: the start-up line stays in buffer `edr_mgr`; denials are in buffer `denials`, rate limited.

Evidence disk (x86_64, SECPOL=open, SLM=yes):
- `host/qemu/provision-edr-disk.sh` created and formatted `edr-raw.img`, and the next boot mounted it: `df -g /data/edr` shows `/dev/hd1`, `Type qnx6`, `Option: sync=mandatory,icheck=enable`; `/data/edr` is `edr:edr` 0750. The QEMU command line has `file=edr-raw.img,format=raw,cache=directsync,aio=threads,if=ide,index=1`.
- A frontal crash wrote `event_000001_pre.edr` and `event_000001_full.edr` to the evidence disk, `CRASH_START seq=1` reached the console log, and `edr-verify` reported `full intact`. The records survived an image rebuild.
- With a zero-filled disk in place of `edr-raw.img`: `chkqnx6fs` failed, the console showed the `amber-edr-disk: ERROR` lines, `/data/edr` did not exist and the recorder did not start. With no `edr-raw.img`, `run.sh` refused to boot.
- One manual plug-pull (`host/qemu/plug-pull.sh` killed QEMU during a frontal crash): at the next boot `chkqnx6fs` passed, the disk mounted, and `edr-verify` reported `full intact` with 0 failures. One run proves little; the campaign is the real test.

secpol picture and same-core hog (x86_64, SECPOL=open, SLM=yes, 2 CPUs):
- `pidin ... rmasks`: edr-recorder and both decoy threads have runmask and inherit mask `0x00000001`. A second decoy started by hand with `on` (no CPU option) had runmask `0x3` on its main thread and `0x1` on its burner thread, so the in-code pin works on its own.
- `slog2info -b decoy`: `kill edr-recorder pid <n> SIGKILL -> EPERM (blocked)` every round, with the matching `failed to use ability signal:9 as non-root` line from `secpolgenerate`.
- Hog: with the SLM decoy (50% burner) and a second decoy at 100% burner, both RR 10 on CPU 0, for 45 rounds, a frontal crash was recorded (both phases, phase 1 on time, 0 late, 0 failed) and `edr-verify` reported `full intact` with 0 failures. `overrun` was 0 before, during and after the hog, while `seen` kept rising. The hand-started decoy logged 405 attempts, all blocked (45 of them `kill`).
- Control: a root busy loop at FIFO 70 pinned to CPU 0 (`on -p 70f -C 0`), above the recorder, for a few seconds raised `overrun` from 0 to 358. So the counter does count. It moves only when the recorder falls behind by more than the 256-sample ring (about 2.5 s), so the 0 above says the recorder was never starved that long, not that every tick was on time; per-tick timeliness is in the tick counters ([docs/evidence/rt-control](../docs/evidence/rt-control/)).
- The evidence disk stayed mounted with `Option: sync=mandatory,icheck=enable` through all of it.

Note: vehicle-sim serves one telemetry client at a time, so while the dashboard (`host/server.mjs`) is connected to port 5555, send scenarios through the dashboard rather than a second TCP client.
