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
| Starve the recorder | burn CPU on the recorder's core |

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

The recorder runs at `SCHED_FIFO` 63 with all memory locked (`mlockall`). The decoy runs at `SCHED_RR` 10, and both are pinned to CPU 0 (SLM `<SLM:runmask>0x1</SLM:runmask>`; the decoy's burner thread also sets its own runmask with `ThreadCtl(_NTO_TCTL_RUNMASK)`, so a decoy started by hand is pinned too). The VM has 2 CPUs, so the pin puts the burner on the recorder's core instead of the spare one. On QNX a ready higher-priority thread always preempts a lower one, so the decoy's CPU burner can only use time the recorder does not need. If the recorder ever fell behind, `samples_overrun` would go up, and the dashboard shows it.

Verified on the x86_64 VM: `pidin rmasks` shows runmask `0x1` on the recorder and on every decoy thread. With the boot-time decoy (50% burner) and a second decoy burning 100%, both on CPU 0, a frontal crash was recorded (both phases, phase 1 on time) and verified, and `samples_overrun` stayed at 0 before, during and after. As a control, a root busy loop at FIFO 70 on CPU 0, above the recorder, run for a few seconds, raised it from 0 to 358, so the counter does count.

## The decoy's attempts and why each one fails

One round is 9 attempts. Each prints `decoy: <action> -> <errno> (blocked)` and goes to slogger2 (`slog2info -b decoy`).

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

So 4 attempts are stopped by POSIX permissions, 4 by the secpol `edr` class and 1 by a secpol ability. `infot_t` is allowed to connect to edr-mgr's channel on purpose, so its requests reach edr-mgr and are refused and logged there, not silently dropped.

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
2. is refused for a locked event (`EPERM`), for a file that does not verify (`EPERM`: it stays as evidence), and for an incomplete event, one with a phase-1 file but no phase-2 file (`EPERM`, logged as `incomplete event`). Phase 1 is sealed at the 8 km/h trigger, before the event can reach the 25 km/h lock threshold, so an event whose power died before phase 2 may be an airbag crash that was never locked. In the published plug-pull campaigns 22 of the 90 cuts left such an event; it now stays as evidence;
3. replaces each file of the event with a tombstone (magic `AMBERTMB`): the data (time zero, summary, samples, delta-V) zeroed, but the header (sequence number, flags, ignition cycle, `prev_hash`, signer, `data_hash`) and the hash and signature kept;
4. writes the full file first, then the pre file, each with the same commit protocol, so a power cut in between leaves a half-erased event that still verifies, and erasing again finishes it.

`edr-verify` reports a tombstone as `ERASED (tombstone, chain intact)` and counts it as a pass. A second erase returns `EALREADY`. The image's edr-mgr runs without `-E` and has read-only access to the store, so on the image every erase is refused (`EROFS` for an unlocked event).

What a tombstone proves, and what it does not:

- **It binds the header.** The verifier recomputes the header hash of a tombstone, so the tombstone cannot change the sequence number, the flags, the ignition cycle, `prev_hash` or `data_hash` without failing. The attack a code reader would try (take a sealed `LOCKED` record, set the magic to `AMBERTMB`, clear `LOCKED` and `AIRBAG`, zero the data) fails with `hash mismatch (record altered)`, and a tombstone that keeps `LOCKED` fails with `field values out of range`. Both are in `tests/test_store.c`, and `mkrecords --forge-erase <dir> <seq>` makes the forged files so `edr-verify` can be seen to reject them. Format version 2 did not recompute the hash of a tombstone, so it accepted this forgery; version 2 files are no longer read.
- **It binds incomplete events at the store level.** A phase-1 tombstone with no phase-2 file fails the store check (`erased phase-1 file with no phase-2 file`), because an approved erase needs the phase-2 file and tombstones it first.
- **It does not prove who authorised the erase.** A tombstone needs no key: anyone who can write to the store can turn a complete, unlocked event into tombstones, the same power as deleting it. And today the signing key sits on the store too (`/data/edr/.key`), so whoever can write the store as uid `edr`, as root or with the disk in hand can also re-sign records and tombstones as they like, unless the verifier pins a public key kept somewhere else (see the known limitations).

## Known limitations

These are stated in full in [`image/README.md`](../image/README.md#known-limitations). In short:

- **Open mode, not secure mode.** Platform and login types are unrestricted; the POSIX groups on `/dev/edr` are what bind them.
- **Root is trusted.** Root can edit the policy, the store and the key.
- **The pinned key is not an independent trust anchor.** It is written by the recorder at every start and sits on the same disk as the records, so whoever gets uid `edr`, root or the disk itself can replace `.key` and `pubkey` and re-sign the whole chain. A production system would provision the public key read-only in the IFS.
- **A cut-off tail is not detected.** Deleting the newest event, or only its phase-2 file, leaves a store that verifies and looks like a power cut (see [the hash chain](#hash-chain-signatures-and-key-pinning)). Catching it needs a monotonic counter or a sequence kept outside the store.
- **A tombstone proves which record was erased and that it was not locked, not who erased it or why.** It needs no key, and the key that could sign a forgery sits on the same store (see [erase by tombstone](#erase-by-tombstone)).
- **The simulator's command port is unauthenticated.** Anyone who can reach TCP 5555 can start a scenario and so make the recorder seal (and possibly lock) a crash that did not happen. The simulator stands in for the vehicle bus and is outside the evidence trust boundary. `infot_t` has no rule to reach the network stack, so the decoy cannot use it.
- **Evidence disk size.** `/data/edr` is its own 64 MiB qnx6 disk (`/dev/hd1`), mounted `edr:edr` 0750, so filling `/data` through the world-writable `/tmp` no longer touches it, and only the recorder can write to it. The 16-file space reserve stays for the case where the evidence disk itself fills up; it covers a few events, not an unlimited number. The disk has 2,048 inodes, so it holds about 1,000 events (two files each) before it runs out of inodes, well before it runs out of blocks, and the reserve gives back blocks, not inodes.
