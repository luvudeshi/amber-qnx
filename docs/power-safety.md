# Power safety

A crash recorder is most likely to lose power at exactly the moment it is writing. Amber's promise: cut the power at any instant and each event is **cleanly absent**, **phase-1 intact** or **full intact**. It is never a torn or half-written file that still looks like evidence.

## The commit protocol

[`edr_store_commit()`](../src/common/edr_store.c) writes one record file in four steps:

1. Write the whole 19,948-byte record to `event_N_<phase>.tmp` (created mode 0444).
2. `fsync()` the `.tmp` file. On fs-qnx6 this makes the data durable.
3. `rename()` the `.tmp` file to `event_N_pre.edr` or `event_N_full.edr`. The rename is atomic: the `.edr` name either does not exist yet or points at the complete file.
4. `fsync()` the directory, so the rename itself is durable.

It refuses to replace a committed file (`EEXIST`): a plain `rename()` would silently overwrite one. If the write fails with `ENOSPC`, the store gives back three records' worth of its 16-record space reserve and tries once more.

Where a power cut lands decides what is left:

| Cut lands | Left on disk | At the next boot |
|---|---|---|
| Before step 2 completes | Maybe a partial `.tmp`, no `.edr` | `.tmp` removed: event cleanly absent |
| Between step 2 and step 3 | A complete `.tmp`, no `.edr` | `.tmp` removed: event cleanly absent |
| After step 3 | `.edr` (durable once step 4 or the next filesystem snapshot completes) | Verifies |

A `.tmp` file is never treated as evidence. `edr-verify -c` (run at boot) and the recorder (at start) both delete leftovers.

### Why this is safe on fs-qnx6

The QNX Power-Safe filesystem (fs-qnx6) is copy-on-write. It never overwrites live metadata in place: changes go to free blocks, and a new superblock commits them as one snapshot. After a power cut the disk mounts at the last completed snapshot, never a mix of two. An `fsync()` forces a snapshot, so after step 2 the file's data is on the disk, and after step 4 the new name is too.

## Two phases

One crash produces up to two files on the same hash chain:

| File | Written | Holds | Deadline |
|---|---|---|---|
| `event_N_pre.edr` | At the trigger | 20 s at 10 Hz and 5 s at 100 Hz before the event, delta-V so far, flags | Durable within `EDR_PHASE1_DEADLINE_MS` = 100 ms of the trigger |
| `event_N_full.edr` | Once delta-V covers 0 to 250 ms | The same pre-crash data plus all 26 delta-V points | None (written only if power lasts) |

The phase-2 file's `prev_hash` is the phase-1 file's hash, and the next event chains to the newest file of this one. So the chain is intact whether or not phase 2 made it to the disk.

The recorder starts the deadline clock before it freezes the rings, so the deadline covers freezing, sealing and committing. Each phase-1 commit is counted as on time or late (`commits_on_time`, `commits_late` on the vehicle bus, `result=ON_TIME|LATE` in `/data/edr/commit.log`). The dashboard shows those counts. The `commit.log` line is written and synced after the commit, outside the deadline clock. Before 9485292 it was only appended, so a power cut could take the newest line even when the record had survived; now only a cut in the short gap between the record and its line can.

If phase 2 fails after phase 1 has committed, the sequence number is still used up: the next event commits as N+1, and the chain continues from the phase-1 file.

An event left with only its phase-1 file is evidence of a crash during which the power went. Phase 1 is sealed at the 8 km/h trigger, before the event could reach the 25 km/h lock threshold, so such an event may never have been locked. It can never be erased: `edr_store_tombstone()` and edr-mgr refuse it (`EPERM`, logged as `incomplete event`), and a phase-1 tombstone with no phase-2 file fails the boot check.

## Setup files: the key and pubkey

The record commit is not the only write that a power cut can hit. The recorder's first start creates the device key, and every start writes the public key. Both are written so that a cut leaves the old state or the new one, never a torn file ([`edr_store.c`](../src/common/edr_store.c)):

- **`.key` (the signing key seed).** Written to `.key.tmp`, synced, then `link()`ed to `.key`, then `.key.tmp` is removed and the directory synced. `link()` fails rather than replace an existing key, so `.key` is either absent or complete. A leftover `.key.tmp` is ignored and replaced.
- **A damaged `.key`.** A `.key` that is not exactly 32 bytes cannot come from this protocol. If the store holds no record, nothing was signed with it, so it is replaced with a new key. If the store holds records, the recorder prints a fatal error and stops, and does not make a new key: a new key would make every earlier record fail as `signed by an unknown key`. A missing `.key` is treated as a first start: a new key is made, and earlier records then fail against the new `pubkey`, which the boot check reports.
- **`pubkey`.** Written as `pubkey.tmp`, synced, then renamed over `pubkey` (no `unlink` first), and the directory synced. A cut leaves the old public key or the new one. It is rewritten only when it differs from the key.
- **Other small files.** `edr_store_write_replace(dir, name, buf, len)` does the same for any setup file (for the recorder's ignition counter, for example): remove a leftover `<name>.tmp`, write it, sync it, rename it over `<name>`, sync the directory.

`edr-verify -c` removes leftover `.tmp` files, these included.

## Verify at boot: the only three outcomes

[`edr-verify`](../src/edr-verify/main.c) checks every file in the directory:

- size is exactly one record, magic and version (3) are right, counts are in range,
- the BLAKE2b `data_hash` matches the data and the header hash matches the header,
- the EdDSA signature over the hash verifies, with the key pinned from `/data/edr/pubkey` (with `-K`, a store that holds records but has no key to pin fails),
- sequence numbers start at 1 with no gaps, every event has a phase-1 file, and a phase-2 file chains to its own phase-1 file,
- every `prev_hash` matches the previous file's hash.

It then classifies the directory (`-j` gives the token in `outcome`):

| `outcome` | Text output | Meaning |
|---|---|---|
| `absent` | cleanly absent | No event files at all |
| `pre-only` | phase-1 intact | Everything verifies; the newest event has only its phase-1 file |
| `full` | full intact | Everything verifies; the newest event has its phase-2 file |
| `corrupt` | corrupt | Any torn file, wrong size, bad hash, bad signature, wrong key, gap or broken link |

An erased event (a tombstone, see [security.md](security.md#erase-by-tombstone)) still verifies, because its header, its signature and its place in the chain are kept. A phase-1 tombstone with no phase-2 file does not, and neither does a phase-1 tombstone next to a phase-2 file that is not a tombstone: an approved erase tombstones phase 2 first, so it never leaves either.

The record format changed to version 3 during the campaigns below (the tombstone now binds the flags). The first three campaigns (90 cuts) ran on version 2 records. `plug-pull-20-v3` (20 cuts) ran on version 3 records, after the evidence disk was provisioned afresh.

## Why a raw `sync=mandatory` qnx6 disk for `/data/edr`

A power-cut test only proves something if the power cut is honest at every layer:

- **QEMU must not cache writes.** With `cache=directsync`, every guest write reaches the host file before QEMU acknowledges it, so killing QEMU loses nothing the guest believed was written.
- **The disk format must not add its own layer.** A raw image has no format metadata of its own (a vmdk or qcow2 does), so the bytes on the host file are exactly the guest's disk.
- **fs-qnx6 must require a disk that can sync.** fs-qnx6's `sync=` option sets the required disk sync capability (`mandatory`, `optional` or `none`). With `sync=mandatory` the filesystem insists that the device can flush its write cache, which the Power-Safe guarantee depends on.
- **Inode checksums.** The disk is formatted with `mkqnx6fs -I crc32` (crc32 inode checksums) and mounted with `icheck=enable`, so damaged metadata is detected instead of trusted.

The standard `mkqnximage` image has one vmdk disk with boot, system and data partitions. Amber puts the evidence on a second, raw disk with its own fs-qnx6 filesystem, mounted at `/data/edr`.

How the evidence disk is set up:

- **The file.** `<vm>/edr-raw.img`, 64 MiB of raw bytes. It sits in the VM directory, not in `output/`, so rebuilding the image keeps the records.
- **QEMU.** [`host/qemu/run.sh`](../host/qemu/run.sh) attaches it as the second disk: `-drive file=edr-raw.img,format=raw,cache=directsync,aio=threads,if=ide,index=1,id=edr0`. The image's disk driver is `devb-eide`, so the guest sees it as `/dev/hd1`. `run.sh` refuses to boot without it.
- **Format, once.** [`host/qemu/provision-edr-disk.sh`](../host/qemu/provision-edr-disk.sh) writes the zero-filled image and boots the VM. It checks a random marker in the first sector, so it can only format the new disk, then runs `mkqnx6fs -q -I crc32 -R 0750:60:60 -v amber-edr /dev/hd1` (inode checksums, root directory `edr:edr` 0750). Nothing else formats the disk.
- **Mount, every boot.** The SLM component `amber-edr-disk` runs before the boot check, the recorder and edr-mgr. It runs `chkqnx6fs -v /dev/hd1` (check only), then `mount -t qnx6 -o sync=mandatory,icheck=enable /dev/hd1 /data/edr`. `df -g /data/edr` on the target shows the options.
- **If it does not mount.** The console shows `amber-edr-disk: ERROR` lines and nothing is repaired or reformatted. The system disk has no `/data/edr` directory underneath, so no record can land there, and the recorder's start script refuses to run unless `/data/edr` is the mounted evidence disk.

## The plug-pull campaign

The harness simulates pulling the plug in the middle of a crash:

1. Boot the image (`host/qemu/run.sh`). The serial console goes to `<vm>/output/console.log` and QEMU's pid to `<vm>/output/qemu.pid`.
2. Start a crash scenario.
3. [`host/qemu/plug-pull.sh`](../host/qemu/plug-pull.sh) follows the serial log until the recorder prints `CRASH_START seq=N` (just before the phase-1 commit), waits a random delay between 0 and 400 ms, and sends `kill -9` to QEMU. That is the power cut: no shutdown, no flush.
4. Boot again. The boot check removes any `.tmp` and verifies the store.
5. [`host/plug-pull/score.py`](../host/plug-pull/score.py) classifies the record directory as `absent`, `pre-only`, `full` or `corrupt`, and reads the phase-1 result (`ON_TIME`, `LATE`, `NONE` or `FAILED`) from `commit.log`. A file `edr-verify` rejects is corrupt.
6. [`host/plug-pull/campaign.py`](../host/plug-pull/campaign.py) adds up one verdict line per run: runs, corrupt, absent, pre-only, full and the phase-1 deadline counts. It exits non-zero if any run is corrupt.

`host/qemu/test-plug-pull.sh` checks the harness itself in dry-run mode (it never signals a process).

[`host/qemu/campaign.sh`](../host/qemu/campaign.sh) runs a whole campaign on the VM in `build/vm`, with the evidence on the raw disk (`/dev/hd1`, qnx6, mounted `sync=mandatory,icheck=enable`):

```
host/qemu/campaign.sh -n 50 --provision
```

- `-n` is the number of runs. `--seed S` makes a campaign repeatable: run *i* passes `--seed` S+*i* to `plug-pull.sh`. Without it the seed comes from the clock. Either way it is written to the local `meta.json`.
- `--provision` formats a fresh evidence disk before run 1, which deletes every record already on it. Without it, the campaign continues the record chain already on the disk.
- `--scenario rear_end` uses the rear-end crash instead of the frontal one. `--dry-run` checks the whole pipeline without a cut.
- Each run boots fresh, waits until the recorder is armed, starts the crash, lets `plug-pull.sh` cut the power, boots again, copies `/data/edr` out over ssh, and scores the copy with `score.py`.
- The chain grows across runs, so a run whose new record left nothing on the disk would look like the previous run's record to `score.py`. The driver reads the newest seq on the disk before each crash. If no file of the new seq survived, it scores the run as absent, unless `score.py` finds the chain corrupt.
- A boot that hangs is tried once more, then counted as a harness error, never as a verdict. A disk that will not mount after a cut counts as corrupt and stops the campaign.
- Results go to `build/plug-pull/<stamp>/` (or `--out`). The published scorecards are in `docs/evidence/plug-pull-*/`: `summary.txt`, `verdicts.txt`, `runs.csv` and `meta.json`. The published copies leave out each run's kill delay, the campaign seed (which would give the delays back) and the campaign's clock times. The local results keep them, and they also hold `commit.log`, which records commit durations, so they stay unpublished.

## Results

All four campaigns ran on the open image, on the raw `sync=mandatory` disk, with a frontal crash: 110 cuts, 0 corrupt, 0 absent, 33 pre-only, 77 full, and all 94 logged phase-1 verdicts on time. The first, second and fourth started from a freshly formatted disk; the third continued the chain already on it.

| Campaign | Recorder | Runs | Corrupt | Absent | Pre-only | Full | Phase-1 on time | Late | None | Harness errors |
|---|---|---|---|---|---|---|---|---|---|---|
| [plug-pull-20](evidence/plug-pull-20/) | `commit.log` not synced | 20 | 0 | 0 | 5 | 15 | 15 | 0 | 5 | 0 |
| [plug-pull-50](evidence/plug-pull-50/) | `commit.log` not synced | 50 | 0 | 0 | 14 | 36 | 39 | 0 | 11 | 0 |
| [plug-pull-20-synced-log](evidence/plug-pull-20-synced-log/) | `commit.log` synced (9485292) | 20 | 0 | 0 | 3 | 17 | 20 | 0 | 0 | 0 |
| [plug-pull-20-v3](evidence/plug-pull-20-v3/) | Record format 3, Part 563 time zero, boot check with `-K` (07568e8) | 20 | 0 | 0 | 11 | 9 | 20 | 0 | 0 | 5 |

- After every one of the 110 cuts, the disk passed `chkqnx6fs` and mounted, and `edr-verify` accepted every record in the chain.
- Each record was either whole or not there at all. No run ended with a torn or rejected file.
- **Phase-1 none** in the first two campaigns does not mean a late or missing record. `score.py` reads the phase-1 result from `commit.log`, and the recorder then appended to it without an `fsync`, so a cut could take its newest line. All 16 runs counted as none are pre-only runs where the phase-1 record survived, and in every run the recorder had printed "commit within deadline" on the serial console before the cut (the `phase1_console` column of `runs.csv`). The recorder now syncs the line, and in the third and fourth campaigns every run's phase-1 verdict reached the disk.
- **Harness errors** in the fourth campaign are runs where the host laptop slept and froze the VM, so `plug-pull.sh` never saw the crash start; they have no verdict, and a second session continued the chain to 20 scored cuts. Its higher share of pre-only runs comes from the Part 563 time zero: phase 2 is now sealed once the 250 ms window after time zero is in, so more of the cut window falls before it. See [its README](evidence/plug-pull-20-v3/README.md).
- No run came out cleanly absent: in every run the phase-1 file was already on the disk when the power went. These campaigns therefore do not exercise a cut inside the phase-1 commit. That branch (a leftover `.tmp` is removed and the store classifies as absent) is covered by the host tests in `tests/test_store.c`, not on the target, and by the crash-point enumeration in `tests/test_crashpoints.c`: it stops a child process right after each storage syscall in turn (every open, write, fsync, rename, unlink and link) of the two-phase commit of a third event, of an erase, and of first-boot key creation, then checks that the store verifies as absent, pre-only or full and that the recorder can seal the next event. In the commit, 3 of the 12 crash points leave the event cleanly absent, 6 pre-only and 3 full.
- In 3 of the 90 runs of the first three campaigns (all in the 50-run campaign) the cut landed inside the phase-2 commit: the boot check printed `removed 1 interrupted commit(s)`, deleted the half-written `.tmp`, and the event scored phase-1 intact. In the other 87 runs the cut came between the two commits or after both, and the boot check had nothing to remove. The fourth campaign's published files do not record this split.

## Limits

- The host crash-point test models a process dying between two syscalls, with the operating system's page cache intact. It is not a model of a disk cache that loses or reorders writes that were not flushed.
- QEMU's `kill -9` models a clean loss of power to the whole machine. It does not model a disk that lies about flushing, brown-outs or torn sectors inside the drive.
- The QEMU drive has no volatile write cache (`cache=directsync`), so every write reaches the host file in order. The test exercises the guest side (buffering in the filesystem, the fs-qnx6 snapshot and the atomic rename). It cannot catch a missing device flush or writes reordered in a real disk's cache.
- The phase-1 deadline is checked by the recorder's own clock. The record says whether each commit was on time or late; it does not prove when the bits reached the platter.
