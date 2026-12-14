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
| `policy/amber.pol` | Base secpol policy. Declares the custom class `edr { read export erase }` and the types `sim_t`, `edr_t`, `edrmgr_t` → `edrmgr_run_t` (derived `run` type), `infot_t` and `edrmaint_t`, plus their channel, ability and attach rules. `infot_t` has no `edr` permission. |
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
- `amber-verify` waits for root-fs.
- `amber-vehicle-sim` waits for `amber-verify` and io-sock, and counts as up once `/dev/shmem/amber_vbus` exists.
- `amber-recorder` waits for vehicle-sim.
- `edr-mgr` waits for the recorder and counts as up once `/dev/edr` exists.
- The decoy waits for `edr-mgr`.

The sealed records in `/data/edr` are mode 0444, but the directory is 0750, so only the `edr` group (edr-mgr) can reach them. The signing key `.key` is mode 0400, owner `edr`. The decoy is in none of these groups, so the direct file attacks fail with `EACCES`, and opening the vehicle bus fails the same way. Its requests through `/dev/edr` reach edr-mgr, which refuses them with `EPERM` and logs them.

## Why `SECPOL=open` (with one restricted type)

A `--secpol=secure` image needs a policy covering every platform type (slogger2, devb, io-sock, sshd, and so on), otherwise it does not boot. `amber.pol` covers only Amber. In `open` mode, `secpolgenerate` uses `amber.pol` as its base policy. `snippets/data_files.amber` replaces `/data/var/secpol/config` (`data.build` keeps the first duplicate entry, and our snippet sorts first) with:

```
option unrestricted
option deny_read_exec
type console_t unrestricted
type infot_t restricted
```

With this config:
- The platform and the trusted Amber types boot unrestricted. Their privileges are recorded in `/dev/secpolgenerate/policy`.
- `infot_t` is held to exactly the base policy. It may connect to the log, the filesystem, the console and `edr-mgr`, but it has no `edr` permission.
- When the decoy calls `secpol_check_permission()` in edr-mgr, the check therefore fails.

To restrict more types:
1. On the target, edit `/data/var/secpol/config` (mode 666), for example `type edrmgr_t restricted`.
2. Check the file with `secpolgenerate -c /data/var/secpol/config -N`. The only errors should be the "already running" ones.
3. Reboot.

To change the policy without rebuilding:
1. Compile it in the container: `secpolcompile -o secpol.bin amber.pol`.
2. Push it: `host/qemu/target.sh push secpol.bin /data/var/secpol/`.
3. Reboot.

To build a secure image:
1. Boot the open image and use the system.
2. Fetch the recorded rules: `host/qemu/target.sh ssh cat /dev/secpolgenerate/policy > delta.pol`.
3. Rebuild with `POLICY=<amber.pol + delta.pol> SECPOL=secure`.

`SECPOL=no` builds an image with no policy. edr-mgr then falls back to group checks: its environment sets `SECPOL_edr_read_GID=65`, `SECPOL_edr_export_GID=65` and `SECPOL_edr_erase_GID=66`. The non-root daemons get `pathspace` and `mem_lock` through SLM/`on -A`.

## Checks after the first boot

- Console log (`build/vm/output/console.log`): look for `amber-verify: PASS`, `edr-recorder: armed ...` and `edr-mgr: serving /dev/edr ...`, followed by the `decoy: ... -> EPERM (blocked)` / `EACCES` lines.
- `pidin -f an_`: the Amber processes should show `sim_t`, `edr_t`, `edrmgr_run_t` and `infot_t`.
- `slmctl` query: the components are running. Run `slay vehicle-sim` and check that SLM restarts it.
- `slog2info -b edr_mgr` and `slog2info -b decoy`: denials are logged with the client pid and type.
- `cat /dev/secpolgenerate/errors`: shows what `infot_t` was refused. If it was refused a channel it needs (for example a platform channel typed `<t>__run`), add an `allow infot_t <t>:channel connect;` rule.
- `ls -l /dev/shmem/amber_vbus`: should be `rw-rw----` `vsim:vbus`. `ls -ld /data/edr`: should be `drwxr-x---` `edr:edr`.
- As root over ssh: `cat /dev/edr/list` and `edr-ctl list` work. `on -T edrmaint_t edr-ctl erase 1` is the only type allowed to erase, and a locked record is still refused. `host/server.mjs` still reads records through `/data/bin/edr-verify`.
