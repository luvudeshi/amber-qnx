# Amber target image (QNX 8.0, QEMU x86_64)

`image/` is the committed `mkqnximage` configuration for the Amber target: the security policy, the image snippets and the build script.

```bash
image/build-image.sh                  # -> build/vm (SECPOL=open, SLM=yes)
host/qemu/run.sh build/vm             # boot it (stop any other QEMU first)
host/qemu/target.sh ssh               # root shell on the target
```

`build-image.sh` builds Amber in the `docker/` container. It copies `snippets/` and `policy/amber.pol` into `build/vm/local/` and checks that the policy compiles. Then it runs this command in the container:

```
LC_ALL=C mkqnximage --type=qemu --arch=x86_64 --hostname=amber \
  --ssh-ident=$HOME/.ssh/amber_qnx_ed25519.pub --secpol=open \
  --policy=<vm>/local/policy/amber.pol --slm=yes --noprompt --build
```

It then checks the generated build files. You can re-run it at any time, but every rebuild wipes the image's `/data` partition.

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

If `edr-mgr`, `decoy-infotainment` or `edr-ctl` does not build, the script warns and builds the image without it.

## Files

| File | Purpose |
|---|---|
| `policy/amber.pol` | Base secpol policy. Declares the custom class `edr { read export erase }` and the types `sim_t`, `edr_t`, `edrmgr_t` → `edrmgr_run_t` (derived `run` type), `infot_t`, `investigator_t` and `edrmaint_t`, plus their channel, ability and attach rules. `infot_t` has no `edr` permission; `investigator_t` has `read export`; only `edrmaint_t` has `erase`. |
| `snippets/uids.amber`, `passwd_file.amber`, `group_file.amber` | Service accounts: `edr` 60, `edrmgr` 61, `vsim` 62, `infot` 63. Groups: `vbus` 64, `edrread` 65 (root, qnxuser), `edrmaint` 66. |
| `snippets/system_files.amber` | Puts the binaries in `/system/bin`, plus two scripts. `amber-boot-verify` runs `edr-verify -c` and always exits 0. `amber-vsim` wraps vehicle-sim with `umask 007`. |
| `snippets/data_files.amber` | Creates `/data/edr` (`edr:edr`, `0750`) and the `/data/bin/*` links that `host/server.mjs` uses. Also holds the `secpolgenerate` config (below). |
| `snippets/slm.amber` | SLM components for the start order and restarts. |
| `snippets/post_start.~90.amber` | The same start order without SLM (`SLM=no`). |
| `snippets/definitions.amber` | Shared macros. `build-image.sh` also generates `definitions.zz_amber_build`, which holds the host binary path and which optional binaries exist. |

## What starts, in order (SLM)

| Component | Program | User:group (supplementary groups) | secpol type | Priority / CPU | Restart |
|---|---|---|---|---|---|
| `amber-verify` | `edr-verify -c -d /data/edr` (verdict printed to the console as `amber-verify: ...`) | 60:60 | `edr_t` | default | runs once (`wait=exit`) |
| `amber-vehicle-sim` | `vehicle-sim -p 5555` | 62:64 | `sim_t` | sets its own | restart |
| `amber-recorder` | `edr-recorder -d /data/edr` | 60:60 (60,64) | `edr_t` | FIFO 63 (its own), CPU 0 | restart |
| `amber-edr-mgr` | `edr-mgr` (mounts `/dev/edr`, then moves itself to `edrmgr_run_t`) | 61:61 (61,60) | `edrmgr_t` | default | restart |
| `amber-decoy` | `decoy-infotainment` | 63:63 | `infot_t` | RR 10, CPU 0 | none |

Dependencies:
- `amber-verify` waits for root-fs and pipe (the script uses a pipe).
- `amber-vehicle-sim` waits for `amber-verify` and io-sock, and counts as up once `/dev/shmem/amber_vbus` exists.
- `amber-recorder` waits for vehicle-sim.
- `edr-mgr` waits for the recorder and counts as up once `/dev/edr` exists.
- The decoy waits for `edr-mgr`.

The sealed records in `/data/edr` are mode 0444, but the directory is 0750, so only the `edr` group (edr-mgr) can reach them. The signing key `.key` is mode 0400, owner `edr`. The decoy is in none of these groups, so the direct file attacks fail with `EACCES`, and opening the vehicle bus fails the same way. Its requests through `/dev/edr` reach edr-mgr, which refuses them with `EPERM` and logs them.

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
- Caveat: an *unrestricted* type passes every check (and the rule is learned). That is why the erase demo below uses the restricted `investigator_t` / `edrmaint_t` types instead of the root shell's `user_root_t`.

Erase / export demo (as root over ssh; `on -T` switches the type):
```
on -T investigator_t -u 1000:1000 edr-ctl export 2 /tmp/e2.edr   # allowed (edr:export)
on -T investigator_t -u 1000:1000 edr-ctl erase 2                # EPERM: no edr:erase
on -T edrmaint_t     -u 1000:1000 edr-ctl erase 1                # EPERM: record is LOCKED
on -T edrmaint_t     -u 1000:1000 edr-ctl erase 2                # EROFS: maintenance mode (-E) is off
on -T infot_t        -u 1000:1000 cat /dev/edr/list              # EPERM: no edr:read
```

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

## Verified on the x86_64 QEMU VM (SECPOL=open, SLM=yes)

- Boot: `amber-verify: PASS`, then vehicle-sim (`sim_t`, 62:64, 20f), edr-recorder (`edr_t`, 60:60, 63f), edr-mgr (`edrmgr_run_t`, 61:61) and the decoy (`infot_t`, 63:63, 10r) all running; no rule for an Amber type in `/dev/secpolgenerate/policy`.
- Crashes sent through the dashboard (`POST /api/scenario`) produce records that verify; each was committed within our own 150 ms deadline (recorder log line).
- `/dev/edr/list` lists them; `investigator_t` export and root `cat /dev/edr/<seq>` are byte-identical to the files and verify with `edr-verify`.
- Decoy: 8 attempts per round, all blocked (4x `EACCES` by file/shm permissions, 4x `EPERM` by edr-mgr's `edr:read` check), 0 allowed; denials in `slog2info -b edr_mgr` and `slog2info -b decoy`.
- Erase: `investigator_t` → `EPERM` (no `edr:erase`); `edrmaint_t` → `EPERM` on a locked record, `EROFS` on an unlocked one (maintenance mode off).
- `slay -9` of vehicle-sim, edr-recorder or edr-mgr: SLM restarts it and a new crash is recorded.
- Power cut (kill QEMU) and reboot: all records persist and the boot check passes.

Note: vehicle-sim serves one telemetry client at a time, so while the dashboard (`host/server.mjs`) is connected to port 5555, send scenarios through the dashboard rather than a second TCP client.
