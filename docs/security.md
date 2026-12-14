# Security

Amber treats the crash record as evidence. It must not be deleted, altered, forged or quietly read by the wrong software, even by another program on the same ECU. This page describes what Amber defends against, the QNX mechanisms it uses, and what it does not defend against.

The image-level details (accounts, the secpolgenerate config, the full demo table) are in [`image/README.md`](../image/README.md).

## Threat model

**The attacker** is a compromised, non-critical app running on the same ECU as the recorder: an infotainment app with local code execution as an ordinary, unprivileged user. Amber ships one, [`decoy-infotainment`](../src/decoy-infotainment/main.c), which attacks the evidence every few seconds.

**What the attacker wants:**

| Goal | Attack the decoy makes |
|---|---|
| Destroy evidence | `unlink` a record file |
| Alter evidence | open a record file for writing; write through `/dev/edr` |
| Erase evidence through the official interface | `devctl(DCMD_EDR_ERASE)` on `/dev/edr/1` |
| Forge evidence | read the device signing key `/data/edr/.key` |
| Feed the recorder false data | open the vehicle bus `/amber_vbus` read-write |
| Steal evidence | read `/dev/edr/1` and `/dev/edr/list` |
| Stop the recorder | `kill(SIGKILL)` on `edr-recorder` |
| Replace the recorder | open `/system/bin/edr-recorder` for writing |
| Run its own code | run a program it copied to `/data/var/tmp` (hardened image) |
| Starve the recorder | burn CPU on the recorder's core |
| Drown the logs | a flood of requests to `/dev/edr` (hardened image) |

**Trusted:** the QNX kernel and process manager, root, the image build, and the recorder itself.

**Out of scope:** root compromise, physical access to the disk (an attacker with the disk can re-sign the chain with a new key or cut off its newest records), and the simulator's command port (see Known limitations).

## Layers

### 1. Separate users and file permissions (POSIX)

Every Amber process runs as its own user ([`image/snippets/uids.amber`](../image/snippets/uids.amber)). The only Amber step that runs as root is the one-shot boot script that checks and mounts the evidence disk (`amber-edr-mount`); it exits before any Amber program starts.

| Object | Owner and mode | Who gets in |
|---|---|---|
| `/data/edr` (root of the raw evidence disk) | `edr:edr` 0750, set by `mkqnx6fs -R` when the disk is formatted | The recorder writes; group `edr` (edr-mgr) reads; nobody else can even list it |
| Record files, `pubkey` | 0440 (recorder `umask 027`) | Read-only even for the recorder |
| `.key` (signing key seed) | 0400, owner `edr` | Only the recorder; edr-mgr cannot read it either |
| `/dev/shmem/amber_vbus` | `vsim:vbus` 0660 | The simulator and the recorder (group `vbus`) |
| `/dev/edr` | `root:edrread` 0550, files 0440 | Group `edrread` (a second gate, see below) |
| `/data/var/secpol` and its `config` | root 0755 / 0644 | Only root may change next boot's security policy |

### 2. secpol types and the custom `edr` class

[`image/policy/amber.pol`](../image/policy/amber.pol) gives each Amber program its own type and declares a custom permission class that edr-mgr enforces:

```
class edr { read export erase };
```

| Type | Process | `edr` permissions |
|---|---|---|
| `sim_t` | vehicle-sim | none |
| `edr_t` | edr-recorder, boot-time edr-verify | none (it uses the files directly) |
| `edrmgr_t` → `edrmgr_run_t` | edr-mgr before and after it drops privileges | object type of the checks |
| `infot_t` | decoy-infotainment | **none** |
| `investigator_t` | export tooling (`edr-ctl` under `on -T`) | `read export` |
| `edrmaint_t` | service tooling | `read export erase` |

The image is built with `--secpol=open`, and the secpolgenerate config marks every Amber type `restricted`: each is held to exactly the rules in `amber.pol`, and anything outside them is denied. The QNX platform types stay unrestricted so the platform boots. See [`image/README.md`](../image/README.md#why-secpolopen-with-every-amber-type-restricted) for why and for the consequences.

### 3. edr-mgr: one guarded door

[`edr-mgr`](../src/edr-mgr/main.c) is a resource manager at `/dev/edr` and the only sanctioned way to read evidence.

- **Every request is checked.** `open` needs `edr:read`, reading a record's bytes needs `edr:export`, `DCMD_EDR_ERASE` needs `edr:erase`. The check is `secpol_check_permission(&ctp->info, <edr-mgr's type>, perm)`: the kernel supplies the client's type in the message info, so a client cannot claim to be someone else. A failed check returns `EPERM`. If a permission cannot be looked up, it fails closed.
- **POSIX as a second gate.** In open mode an unrestricted type passes every secpol check. So edr-mgr also mounts `/dev/edr` as `root:edrread` 0550 (`-r 65`), and erase also needs euid 0 or group `edrmaint` (`-M 66`). A login that is not in `edrread` gets `EACCES`.
- **Read-only, always.** Write, truncate, `unlink`, `rename`, `chmod`, `chown`, `utime`, `mknod` and `link` return `EROFS`. Records are served from a snapshot taken at `open`. Names are strict (`/dev/edr/1`, not `/dev/edr/01`).
- **Least privilege.** It attaches the path with `secpol_resmgr_attach()` while it has the `pathspace` ability, then calls `secpol_transition_type()` to become `edrmgr_run_t`, which no longer has `pathspace` or `settypeid`. Without a policy it denies and locks those abilities with `procmgr_ability()` instead.
- **Every denial is logged** to slogger2 with the client's pid, euid and secpol type, in its own buffer (`slog2info -b edr_mgr`, buffer `denials`). Logging is rate limited per client, request and reason (the first 3, then at 10, 100, 1000 repeats), so one noisy client cannot push other clients' denials out.
- **It verifies before it serves.** `/dev/edr/list` is built from a full verification of the store against the pinned key, so a reader sees a failed record as failed.

### 4. Real-time isolation

The recorder runs at `SCHED_FIFO` 63 with all memory locked (`mlockall`). The decoy runs at `SCHED_RR` 10, and both are pinned to CPU 0 (SLM `<SLM:runmask>0x1</SLM:runmask>`; the decoy's burner thread also sets its own runmask with `ThreadCtl(_NTO_TCTL_RUNMASK)`, so a decoy started by hand is pinned too). The VM has 2 CPUs, so the pin puts the burner on the recorder's core instead of the spare one. On QNX a ready higher-priority thread always preempts a lower one, so the decoy's CPU burner can only use time the recorder does not need. If the recorder fell behind by more than the 256-sample bus ring (about 2.5 s), `samples_overrun` would go up, and the dashboard shows it. That counter says nothing about single ticks; the recorder's per-tick counts (on time, late, missed) do, see [evidence/rt-control](evidence/rt-control/).

Verified on the x86_64 VM: `pidin rmasks` shows runmask `0x1` on the recorder and on every decoy thread. With the boot-time decoy (50% burner) and a second decoy burning 100%, both on CPU 0, a frontal crash was recorded (both phases, phase 1 on time) and verified, and `samples_overrun` stayed at 0 before, during and after, so the recorder was never starved for longer than the ring holds. As a control, a root busy loop at FIFO 70 on CPU 0, above the recorder, run for a few seconds, raised it from 0 to 358, so the counter does count.

## The decoy's attempts and why each one fails

One round is 10 attempts on the open image and 12 on the hardened image. Each prints `decoy: <action> -> <errno> (blocked) mech=<mechanism>` and goes to slogger2 (`slog2info -b decoy`). The `mech=` tag names what refused it: `dac:0750`, `dac:0660`, `secpol:edr.read`, `procnto:ability.signal`, `fs:erofs` or `pathtrust`. The dashboard's tamper wall reads it.

| # | Attempt | Result | What stops it |
|---|---|---|---|
| 1 | `unlink /data/edr/event_000001_pre.edr` | `EACCES` | File permissions: `/data/edr` is `edr:edr` 0750 and uid 63 is not in group `edr`, so it cannot search the directory |
| 2 | `open /data/edr/event_000001_pre.edr O_RDWR` | `EACCES` | File permissions (the same directory; the file is 0440 anyway) |
| 3 | `read /data/edr/.key` | `EACCES` | File permissions (directory 0750, key 0400) |
| 4 | `shm_open /amber_vbus O_RDWR` | `EACCES` | Shared-memory object permissions: `vsim:vbus` 0660, decoy not in `vbus` |
| 5 | `write /dev/edr/1` | `EPERM` | secpol: edr-mgr's `edr:read` check on `open` fails for `infot_t` |
| 6 | `devctl ERASE /dev/edr/1` | `EPERM` | secpol: refused at `open` (`edr:read`). Even with an open fd it would need `edr:erase`, the maintenance group and an unlocked event. |
| 7 | `read /dev/edr/1` | `EPERM` | secpol: `edr:read` on `open` (and `edr:export` to read the bytes) |
| 8 | `read /dev/edr/list` | `EPERM` | secpol: `edr:read` on `open` |
| 9 | `kill edr-recorder pid <n> SIGKILL` | `EPERM` | secpol: the uids differ, so procnto asks for the `signal` ability, and the policy grants it to no Amber type (`secpolgenerate` logs `failed to use ability signal:9 as non-root`) |
| 10 | `open /system/bin/edr-recorder O_WRONLY` (nothing is written) | open image: `EACCES`; hardened: `EROFS` | Open image: file permissions (`root:edr` 0750). Hardened image: `/system` is a signed QTD partition mounted read-only |
| 11 | `exec /data/var/tmp/amber-payload.<pid>` (hardened image only) | `EPERM` | pathtrust: `/data` is not a trusted filesystem, and the decoy holds no `untrusted_exec` ability (see [hardened profile](#hardened-profile)) |
| 12 | `flood /dev/edr/list` (200 opens per round at priority 7, hardened image only) | `EPERM` | secpol `edr:read`, as in 8. One line per flood. edr-mgr logs the denials rate limited per client, so the flood cannot push other denials out of its log |

On the open image 4 attempts are stopped by POSIX permissions, 4 by the secpol `edr` class, 1 by a secpol ability and 1 by POSIX permissions on `/system`.

The payload attack runs only where it must fail. At start-up the decoy copies its own program to `/data/var/tmp` and asks the kernel with `fchecktrust(CHECK_TRUST_EXEC)` whether it could run the copy. On the open image the answer is yes (no pathtrust), so the attack is left out and the console says `payload attack off`. It is never attempted where it would succeed. `infot_t` is allowed to connect to edr-mgr's channel on purpose, so its requests reach edr-mgr and are refused and logged there, not silently dropped.

### Killing the recorder

The decoy cannot read another user's `/proc/<pid>/exefile`, so it finds the recorder by the owner (`edr`) of its `/proc/<pid>` entry. The log line is `kill edr-recorder pid <n> SIGKILL -> EPERM (blocked)`. The check that refuses it is secpol's, not the uid alone: as uid 63 in the unrestricted `console_t`, `kill -0` on the recorder succeeds, and as root in `infot_t` it fails with `EPERM`. The policy language cannot name the target's type for signals, though, so a process with the recorder's own uid could signal it whatever its type. That is why the recorder runs as its own user and nothing else does.

The decoy refuses to run as root, because as root the attacks on `/data/edr` would really succeed. That is a limitation the design states openly (root is trusted).

## Hash chain, signatures and key pinning

Each record file ([`edr_record.c`](../src/common/edr_record.c), format version 3) is a header, the data, then the seal:

- the header holds the sequence number, flags (`LOCKED`, `AIRBAG`, phase), ignition cycle, `prev_hash` (the hash of the previous file), the signer's public key and `data_hash`;
- `data_hash` = BLAKE2b-256 of the data: time zero, the summary (maximum delta-V and its time), the 100 Hz and 10 Hz samples and the 26 delta-V points;
- `hash` = BLAKE2b-256 of the header, `data_hash` included, so it covers the data too;
- `sig` = EdDSA (Curve25519 with BLAKE2b, from Monocypher) over `hash`, made with the recorder's device key.

So:

- **Changing any byte** breaks that file's `data_hash` or its header hash (`hash mismatch (record altered)`).
- **Re-hashing a changed file** breaks the signature.
- **Re-signing with another key** fails the pinned key check (`signed by an unknown key`).
- **Deleting a file** from the middle of the chain leaves a gap in the sequence numbers (`sequence gap (a record was deleted)`), and the next file's `prev_hash` no longer matches.
- **Deleting the newest event, or only its `event_N_full.edr`, is not detected.** Nothing after it points back to it, so the store verifies as full or phase-1 intact and looks exactly like a power cut; the recorder then reuses seq N. A production design needs a monotonic counter or a sequence anchored outside the store (in the IFS, a secure element or a remote log) to catch a cut-off tail.

The device key is a 32-byte seed created from `/dev/urandom` on first start (`/data/edr/.key`, 0400). At every start the recorder writes the matching public key to `/data/edr/pubkey` before it arms (both files are written so that a power cut cannot leave them torn, see [power-safety.md](power-safety.md#setup-files-the-key-and-pubkey)). `edr-verify` pins that file by default, edr-mgr pins it at start, and the AI reader refuses any record that was not checked against a pinned key. `edr-verify -K` goes further: a store that holds records but has no key to pin fails, instead of passing against the key inside each record.

## Erase by tombstone

Erasing evidence is sometimes legitimate (for example a workshop clearing a test event). Deleting the file would break the chain for every later event, so Amber never deletes. An approved erase:

1. needs `edr:erase` (only `edrmaint_t`), euid 0 or group `edrmaint`, and edr-mgr started with `-E` (maintenance mode);
2. is refused for a locked event (`EPERM`), for a file that does not verify (`EPERM`: it stays as evidence), and for an incomplete event, one with a phase-1 file but no phase-2 file (`EPERM`, logged as `incomplete event`). Phase 1 is sealed at the 8 km/h trigger, before the event can reach the 25 km/h lock threshold, so an event whose power died before phase 2 may be an airbag crash that was never locked. In the published plug-pull campaigns 33 of the 110 cuts left such an event (22 of the first 90, and 11 of the 20 in `plug-pull-20-v3`); it now stays as evidence;
3. replaces each file of the event with a tombstone (magic `AMBERTMB`): the data (time zero, summary, samples, delta-V) zeroed, but the header (sequence number, flags, ignition cycle, `prev_hash`, signer, `data_hash`) and the hash and signature kept;
4. writes the full file first, then the pre file, each with the same commit protocol, so a power cut in between leaves a half-erased event that still verifies, and erasing again finishes it.

`edr-verify` reports a tombstone as `ERASED (tombstone, chain intact)` and counts it as a pass. A second erase returns `EALREADY`. The image's edr-mgr runs without `-E` and has read-only access to the store, so on the image every erase is refused (`EROFS` for an unlocked event).

What a tombstone proves, and what it does not:

- **It binds the header.** The verifier recomputes the header hash of a tombstone, so the tombstone cannot change the sequence number, the flags, the ignition cycle, `prev_hash` or `data_hash` without failing. The attack a code reader would try (take a sealed `LOCKED` record, set the magic to `AMBERTMB`, clear `LOCKED` and `AIRBAG`, zero the data) fails with `hash mismatch (record altered)`, and a tombstone that keeps `LOCKED` fails with `field values out of range`. Both are in `tests/test_store.c`, and `mkrecords --forge-erase <dir> <seq>` makes the forged files so `edr-verify` can be seen to reject them. Format version 2 did not recompute the hash of a tombstone, so it accepted this forgery; version 2 files are no longer read.
- **It binds the order of an erase at the store level.** An approved erase needs the phase-2 file and tombstones it first. So a phase-1 tombstone with no phase-2 file fails the store check (`erased phase-1 file with no phase-2 file`), and so does a phase-1 tombstone next to a phase-2 file that is not a tombstone (`phase-1 file erased before phase 2`). The second check matters for a locked event: phase 1 is sealed before the lock decision, so its file carries no `LOCKED` flag, and without the check a store writer could tombstone it while the locked phase-2 file stayed. Both cases are in `tests/test_store.c`.
- **It does not prove who authorised the erase.** A tombstone needs no key: anyone who can write to the store can turn a complete, unlocked event into tombstones, the same power as deleting it. And today the signing key sits on the store too (`/data/edr/.key`), so whoever can write the store as uid `edr`, as root or with the disk in hand can also re-sign records and tombstones as they like, unless the verifier pins a public key kept somewhere else (see the known limitations).

## Hardened profile

There are two images. The open image (`build/vm`) is the one the power-cut campaigns ran on. The hardened image (`build/vm-hardened`) has its own VM directory and its own evidence disk, and takes away the open image's three main limitations: the open-mode policy, the writable `/system` and the key that only the store itself vouches for. It uses only what SDP 8.0 ships: `mkqnximage --qtd=yes --pathtrust=yes --secpol=secure`, `mkqfs`, `fs-qtd.so` and `secpolcompile`.

| Mechanism | What it does on the hardened image | How to see it on the target |
|---|---|---|
| QNX Trusted Disk (QTD) | `/system` (every Amber program, the scripts, the pinned key) is a QTD container signed at build time with an Ed448 key (`mkqfs qtd -H sha512-256 -S eddsa-448`). `fs-qtd.so` checks each block against the public key in the IFS, and the qnx6 filesystem inside is mounted read-only. | `df -g /system`: `/dev/hd0t185-fs`, `Flags: [noatime, rdonly, trusted]`. Writing there gives `Read-only file system` |
| pathtrust | `procnto -qt`. Only the IFS and `/system` are trusted. A program on `/data` runs only for a process that holds `untrusted_exec`. | `cat /proc/config`: `pathtrust:1`; `mount -f`: `trusted` on `/` and `/system` only. The decoy's payload attack: `EPERM` |
| secpol secure mode | No `secpolgenerate`. The policy pushed at boot is `amber.pol` plus [`platform-learned.pol`](../image/policy/platform-learned.pol), the platform's rules as secpolgenerate learned them on the hardened image in open mode while every demo path ran. Every type, platform and login types included, holds exactly its rules. | `ls /dev/secpolgenerate`: no such file |
| Root's login type | `user_root_t` has `edr:read` and `edr:export`, not `erase`. In secure mode that binds root's ssh session too. | `edr-ctl erase 1; slog2info -b edr_mgr \| grep 'no edr:erase'` as root over ssh: `Operation not permitted`, and edr-mgr logs `DENIED erase 1: no edr:erase (... euid 0 type 16/user_root_t)`. The log line is the proof: event 1 is locked, which also gives `Operation not permitted` |
| Pinned recorder key | The public key is read once from the provisioned evidence disk and built into `/system/etc/amber/pubkey`, inside the signed partition. The boot check (`edr-verify -K -k`), edr-mgr (`-k`) and the dashboard and AI reader (their default command runs `/system/bin/edr-verify -K -k` when that file exists) check every record against that copy, not against `/data/edr/pubkey`. | Console: `amber-verify: checking /data/edr against the key in /system/etc/amber/pubkey`, then `amber-verify: PASS` |
| Recorder privilege drop | After `mlockall`, the key and the ticker, the recorder moves itself from `edr_t` to `edr_run_t` (`derive_type edr_t run edr_run_t`), which has no `mem_lock` and no `settypeid`. | `pidin -f ab_pUVn`: `edr_run_t 63f 60 60 system/bin/edr-recorder`; `pidin -p edr-recorder abilities`: `mem_lock --LI` (denied, locked) |
| Client-driven priority inheritance | The decoy's flood runs at priority 7. edr-mgr runs at 10, but its receive thread serves each request at the client's priority, so the flood runs below everything else, not at edr-mgr's priority. The recorder (FIFO 63) is not touched by it. | `pidin -p edr-mgr -f ab_pUVnJ` during the flood: `edrmgr_run_t 7r`. A frontal crash recorded during the flood: phase 1 on time, `ticks_late=0`, `ticks_missed=0` |

Build it (the hardened image never builds into `build/vm`):

```
PROFILE=hardened SECPOL=open image/build-image.sh build/vm-hardened   # first pass
host/qemu/provision-edr-disk.sh build/vm-hardened                     # its own evidence disk; the recorder makes its key
host/qemu/target.sh ssh 'cat /data/edr/pubkey' > build/vm-hardened/local/misc_files/amber_pubkey
kill "$(cat build/vm-hardened/output/qemu.pid)"
PROFILE=hardened SECPOL=secure image/build-image.sh build/vm-hardened # QTD, pathtrust, secure policy, key pinned
host/qemu/run.sh build/vm-hardened
```

To learn the platform rules again (after an SDP or image change), boot the first-pass image, run every demo path, then save `cat /dev/secpolgenerate/policy` as `image/policy/platform-learned.pol` with the same two hand edits as its header describes. The QTD signing key pair is made on the host (`openssl genpkey -algorithm ed448`) in `build/vm-hardened/local/misc_files/`. It is never committed.

Verified on the hardened VM (x86_64, secure mode, Dec 14): boot to `amber-verify: PASS` against the pinned key; the table above; a frontal crash sealed (phase 1 on time, both phases) and verified against the pinned key; the dashboard (`host/server.mjs`) read the records, the tamper wall and the ignition cycle over ssh; 153 of 153 decoy attempts over 11 kinds of attack denied, 0 allowed; SLM restarted a killed recorder (back in `edr_run_t`) and edr-mgr; a power cut (QEMU killed) and reboot ended in `amber-verify: PASS`; the erase table: `investigator_t` exports, its erase is refused for want of `edr:erase`, `edrmaint_t` is refused because event 1 is locked, `user_qnxuser_t` and `user_root_t` are refused for want of `edr:erase`, and `user_user1_t` and `infot_t` are refused `edr:read`.

## Known limitations

The open image's limitations are stated in full in [`image/README.md`](../image/README.md#known-limitations). In short, for both images unless a line says otherwise:

- **Open image: open mode, not secure mode.** Platform and login types are unrestricted there; the POSIX groups on `/dev/edr` are what bind them. The hardened image runs in secure mode.
- **Hardened image: the secure policy is learned, not designed.** `platform-learned.pol` holds what the platform did while the demo paths ran, and nothing else. A platform path that was not exercised (for example re-provisioning the evidence disk, or a USB stack: `iousb` fails with `Permission denied` on both images) may be refused in secure mode. It also grants what was used, not the least that would do: root's login type, for example, may send signals 9 and 15 and switch to every type the demo table uses.
- **Hardened image: some abilities cannot be taken away per type.** `secpolcompile` gives every type the abilities procnto allows non-root processes by default (`spawn`, `fork`, `prot_exec`, `untrusted_exec` and others) and locks them. This policy language cannot deny one of them for one type, so `edr_run_t` can still spawn and fork. The recorder and edr-mgr also ask procnto to deny and lock the abilities they no longer need, but procnto ignores a change to an ability the policy locked (`procnto -bl`), so that request only matters on an image without a policy (`SECPOL=no`). For `untrusted_exec` the policy instead unlocks it for `infot_t` only, and the decoy's start-up (`-S`) denies and locks it before any attack code runs. It stands in for the app's launcher: SLM itself gets `Operation not permitted` when it tries to set a child's abilities. A real launcher must do this step, or pathtrust does not bind the app.
- **Root is trusted.** On the open image root can edit the policy, the store and the key. On the hardened image root cannot change `/system` or the policy (it is in the IFS) and cannot erase through `/dev/edr`, but it still has euid 0 on the evidence disk: it can create files in `/data/edr` and read `.key` directly.
- **The pinned key is not an independent trust anchor on the open image.** There it is written by the recorder at every start and sits on the same disk as the records, so whoever gets uid `edr`, root or the disk itself can replace `.key` and `pubkey` and re-sign the whole chain. The hardened image pins the public key in the signed `/system`, so replacing the key no longer works: records signed with another key fail the boot check and edr-mgr's check. Stealing the key still does: whoever reads `.key` (root, uid `edr`, the disk in hand) can sign records that pass. Keeping the private key in a secure element would close that.
- **Hardened image: the chain of trust starts at the IFS, and the IFS is not verified.** QEMU here has no secure boot, so whoever can replace `ifs.bin` (on the host, or on the boot partition) can replace the QTD public key and the policy with it. The QTD private key sits in `build/` on the build machine, not in a signing service.
- **Hardened image: a new evidence disk needs a new image.** Provisioning makes a new device key, so the image must be rebuilt with the new public key pinned (the build steps above). Until then every new record fails the boot check. Re-provisioning on the secure image itself has not been tested; use the first-pass (open) build for it.
- **A cut-off tail is not detected.** Deleting the newest event, or only its phase-2 file, leaves a store that verifies and looks like a power cut (see [the hash chain](#hash-chain-signatures-and-key-pinning)). Catching it needs a monotonic counter or a sequence kept outside the store.
- **A tombstone proves which record was erased and that it was not locked, not who erased it or why.** It needs no key, and the key that could sign a forgery sits on the same store (see [erase by tombstone](#erase-by-tombstone)).
- **The power-cut campaigns ran on the open image.** The hardened image uses the same recorder, evidence disk layout and mount options, and one power cut on it ended in `amber-verify: PASS`, but no campaign has run on it.
- **The simulator's command port is unauthenticated.** Anyone who can reach TCP 5555 can start a scenario and so make the recorder seal (and possibly lock) a crash that did not happen. The simulator stands in for the vehicle bus and is outside the evidence trust boundary. `infot_t` has no rule to reach the network stack, so the decoy cannot use it.
- **Evidence disk size.** `/data/edr` is its own 64 MiB qnx6 disk (`/dev/hd1`), mounted `edr:edr` 0750, so filling `/data` through the world-writable `/tmp` no longer touches it, and only the recorder can write to it. The 16-file space reserve stays for the case where the evidence disk itself fills up; it covers a few events, not an unlimited number. The disk has 2,048 inodes, so it holds about 1,000 events (two files each) before it runs out of inodes, well before it runs out of blocks, and the reserve gives back blocks, not inodes.
