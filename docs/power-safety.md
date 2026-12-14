# Power safety

A crash recorder is most likely to lose power at exactly the moment it is writing. Amber's promise: cut the power at any instant and each event is **cleanly absent**, **phase-1 intact** or **full intact**. It is never a torn or half-written file that still looks like evidence.

## The commit protocol

[`edr_store_commit()`](../src/common/edr_store.c) writes one record file in four steps:

1. Write the whole 19,916-byte record to `event_N_<phase>.tmp` (created mode 0444).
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

The recorder starts the deadline clock before it freezes the rings, so the deadline covers freezing, sealing and committing. Each phase-1 commit is counted as on time or late (`commits_on_time`, `commits_late` on the vehicle bus, `result=ON_TIME|LATE` in `/data/edr/commit.log`). The dashboard shows those counts.

## Verify at boot: the only three outcomes

[`edr-verify`](../src/edr-verify/main.c) checks every file in the directory:

- size is exactly one record, magic and version are right, counts are in range,
- the BLAKE2b hash matches the contents,
- the EdDSA signature over the hash verifies, with the key pinned from `/data/edr/pubkey`,
- sequence numbers start at 1 with no gaps, every event has a phase-1 file, and a phase-2 file chains to its own phase-1 file,
- every `prev_hash` matches the previous file's hash.

It then classifies the directory (`-j` gives the token in `outcome`):

| `outcome` | Text output | Meaning |
|---|---|---|
| `absent` | cleanly absent | No event files at all |
| `pre-only` | phase-1 intact | Everything verifies; the newest event has only its phase-1 file |
| `full` | full intact | Everything verifies; the newest event has its phase-2 file |
| `corrupt` | corrupt | Any torn file, wrong size, bad hash, bad signature, wrong key, gap or broken link |

An erased event (a tombstone, see [security.md](security.md)) still verifies, because its signature and its place in the chain are kept.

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

<!-- TODO(integrate): document host/qemu/campaign.sh once it lands: its exact command line (number of runs, vm dir), what it boots, which disk it uses, and that results go to docs/evidence/plug-pull-<N>/ (verdicts.txt and the summary). -->

## Results

<!-- TODO(integrate): fill in from docs/evidence/plug-pull-<N>/ once a campaign has run on the raw sync=mandatory disk. Counts only: runs, corrupt (must be 0), absent, pre-only, full, phase-1 on time / late / none. Link the evidence directory. No timings, no kill delays per run, no boot times. -->

No campaign result is claimed here yet.

## Limits

- QEMU's `kill -9` models a clean loss of power to the whole machine. It does not model a disk that lies about flushing, brown-outs or torn sectors inside the drive.
- The phase-1 deadline is checked by the recorder's own clock. The record says whether each commit was on time or late; it does not prove when the bits reached the platter.
