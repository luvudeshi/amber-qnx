# Devpost write-up: Amber (QNX Global Hackathon, Automotive & Mobility)

> Team-only notes sit above the "PASTE INTO DEVPOST" line. Everything below it goes into the Devpost description.
> Licence 4.6(i): **no timing, latency, jitter, throughput or performance numbers** anywhere (text, images, video, dashboard screenshots). Counts and on-time/late verdicts only. Allowed durations: the quoted NHTSA requirement (5 s / 20 s, 10 Hz, 8 km/h within 150 ms), always labelled as the law's, and crash physics in the simulated event data (delta-V and its time after time zero, e.g. −37.7 km/h at 110 ms). Never a commit, fsync, boot or reconstruction time.
> Licence 4.6(g): no QNX SDP headers or binaries in the repo or attachments.
> Deadline: Dec 15 2026, 2:00 PM ET (1:00 PM CST). Before pasting: search for `PLACEHOLDER` and expect 0 hits.
> One project only: Amber. Bonus we go for: **Best Use of QNX-specific Technologies** (the "QNX-specific technologies" section below is written for it).

## Still open (team only)

Read from luvudeshi/amber-qnx `main` on 2026-12-14 (README numbers strip, `docs/evidence/*/summary.txt`, `docs/security.md`, `docs/part563-mapping.md`, `docs/demo-script.md`, `docs/qnx-evidence.md`).

1. **Repo public** (P29). Still private; make it public, check the Apache-2.0 licence shows in About, then delete the P29 tag in Links.
2. **Video URL** (P30). Luv records from `docs/demo-script.md` on the hardened image; paste the YouTube URL here and in the README "Demo video" link (`#demo-video` placeholder).
3. **Devpost form extras**: check qnx.devpost.com for extra required fields and whether the QNX-specific bonus needs a tick box.
4. **Optional screenshots** for the Evidence table (`uname -a`, `pidin -f ab_pUVn`, `df -g /data/edr`): no captured logs are committed; the table cites the README's proof commands instead. Crop timestamps if you add them.
5. **Tagline** re-count after any edit (≤ 200 chars).

## Corrections log (team only)

- Power cuts: **110 cuts in four campaigns** (plug-pull-20, plug-pull-50, plug-pull-20-synced-log, plug-pull-20-v3): 0 corrupt, 0 absent, 77 full, 33 pre-only; 94 of 94 logged phase-1 verdicts on time (16 cuts in the first two campaigns ran before `commit.log` was synced, so no verdict was logged). Only plug-pull-20-v3 ran on record format 3 and the Part 563 time zero; all four ran on the open image.
- Image: the **hardened image** (`PROFILE=hardened`, `build/vm-hardened`) has a QTD-signed read-only `/system`, pathtrust, secpol in secure mode, the recorder dropping to `edr_run_t`, and root's `edr-ctl erase` denied (`no edr:erase`). It passed its go/no-go check on Dec 14 and the video is recorded on it.
- Tamper: **153 of 153** attempts denied across **11 kinds** on the hardened image (10 kinds on the open image); the wall tags each with the mechanism that refused it.
- Recorder ticks (rt-control): at normal priority (FIFO 63) 10 of 10 crashes recorded, **8 of 17,795 ticks late**; with the recorder below the load, **0 of 10 crashes recorded** (16,003 ticks late).
- Records: **format 3**; signature = Monocypher EdDSA (Curve25519 with BLAKE2b) over a BLAKE2b-256 header hash that covers a hash of the data; tombstones bind their flags. Not standard Ed25519.
- secpol type is `edr_t` (`edr_run_t` after the drop on the hardened image), plus the custom class `edr`. The recorder shares CPU 0 with the decoy's burner, not "its own core". `/dev/edr` already exists. Adaptive partitioning is not in this SDP install, so it is not in "Next".

## Project name

**Amber: the crash recorder that survives the crash** (replaces "Untitled"; README title is "Amber: a crash recorder that survives the crash"). Alternatives: "Amber EDR: tamper-evident black box for software-defined vehicles"; "Amber: sealed crash evidence on QNX 8.0".

## Tagline (200 characters max)

> A car's black box on QNX 8.0 that survives the crash it records: sealed on deadline, intact after 110 power cuts, locked against rogue apps, and explained by AI that cites every fact.

(183 characters. Re-count after any edit.) Alternative (192): "Amber is a crash recorder on QNX 8.0. Pull the plug mid-crash and the record still verifies. A hacked infotainment app on the same chip can't touch it. AI explains each crash, citing the data."

---

------------------------------ PASTE INTO DEVPOST BELOW THIS LINE ------------------------------

## In 15 seconds

We cut the power to a QNX 8.0 crash recorder (by killing its QEMU VM) in the middle of a crash, 110 times in four campaigns. After every reboot the evidence still verified: 0 corrupt records. Then a rogue infotainment process on the same CPU core kept attacking the evidence: on the hardened image QNX denied 153 of 153 attempts of 11 kinds, from reading and erasing records to killing the recorder, replacing its program and running a copied payload.

## Inspiration

After a crash, the car's event data recorder (EDR) is often the only neutral witness, and the rules are tightening. NHTSA's latest rule raises required pre-crash data from 5 to 20 seconds at 10 samples a second (phased in from 2028). The EU has required EDRs in new cars since 2024, with crash data protected against tampering. And in software-defined vehicles the recorder shares a chip with infotainment and AI. It must keep more data, survive losing power mid-write, and show nothing else on that chip changed the record. Guaranteed scheduling, a power-safe filesystem and OS-enforced isolation are what QNX is built for.

## What it does

Amber is a crash recorder running on QNX 8.0 (x86_64 QEMU target), in two images: an open image and a hardened image (`PROFILE=hardened`).

- **Writes each crash in two steps.** At the trigger a sealed phase-1 record (`event_N_pre.edr`), then the full record (`event_N_full.edr`) once the crash pulse is captured. Record format 3: each file's BLAKE2b header hash covers the sequence number, flags, ignition cycle, the previous file's hash and a hash of the data, and is signed with EdDSA (Monocypher). Editing a record or its flags, re-signing with another key, or deleting one from the middle breaks the chain. An approved erase leaves a tombstone that still binds its flags, so a locked crash cannot be passed off as erased.
- **Survives power loss mid-write.** Records go to their own QNX Power-Safe (`qnx6`) disk mounted `sync=mandatory`. Each commit writes a temp file, `fsync`s it, renames it into place and `fsync`s the directory. At boot `edr-verify` sorts every interrupted crash into absent, phase-1 intact or full intact; anything else counts as corrupt. In all 110 cuts the phase-1 record was already on disk (77 full, 33 pre-only); the absent case is covered by host tests.
- **Locks other software out.** Every component runs as its own user and secpol type (the recorder `edr_t`). The evidence is served only through a read-only resource manager, `/dev/edr`, guarded by a custom secpol class `edr { read export erase }`. On the hardened image `/system` is a QTD-signed read-only partition, pathtrust only runs programs from trusted filesystems, secpol runs in secure mode, the recorder drops to `edr_run_t` after start-up, and even root's login may read records but not erase them. A decoy infotainment process (`infot_t`) attacks all of it; the dashboard's tamper wall shows every attempt and the mechanism that refused it.
- **Counts every deadline as on time or late.** The recorder runs at `SCHED_FIFO` 63 with memory locked, woken by a QNX timer pulse, pinned to CPU 0 together with the decoy's CPU burner, so the priority scheduler, not a spare core, protects it. Every phase-1 seal is logged as on time or late, and every tick as on time, late or missed.
- **Follows Part 563.** Trigger (8 km/h within 150 ms, the law's figure), the continuously running time zero and end of event are implemented as the rule defines them; airbag-level crashes (25 km/h simulated threshold) are locked. In the hardened image's frontal crash the maximum delta-V is −37.7 km/h at 110 ms after time zero. 9 of the 14 Table I elements are recorded and 1 partially (details below).
- **Explains the record to investigators.** A host-side AI reader verifies the record against the pinned key first, then a small local model (qwen2.5:3b via Ollama) writes a plain-English summary in which every sentence cites numbered facts from the record; a checker removes any sentence whose numbers or claims are not in its cited facts and shows it struck through with the reason. With no model available it falls back to a checked template narrative. No AI runs on the vehicle side.
- **One command, one screen.** `host/demo.sh` checks the QNX VM, the dashboard, the records and the AI model, and marks anything to `fix`; `host/demo.sh scenes highway frontal` then sends the scenarios on cue. The dashboard (`host/server.mjs`) shows the live car, sealed records, one record's investigation, the AI reconstruction, the power-cut results and the tamper wall. No QNX licence? `make demo` runs the same recorder code on macOS or Linux.

## QNX-specific technologies

Amber is built from QNX mechanisms, not on top of a generic POSIX layer:

- **Message passing, end to end.** The recorder blocks in `MsgReceivePulse()` on a private channel (`ChannelCreate(_NTO_CHF_PRIVATE)`), woken by a `timer_create()` pulse that carries its own priority. `/dev/edr` is a `resmgr`/`iofunc` server with a custom OCB and typed `devctl` commands (`DCMD_EDR_INFO`, `DCMD_EDR_ERASE`); the kernel puts the client's secpol type in every message, so edr-mgr checks `secpol_check_permission()` on each open, read and devctl and the client cannot lie about who it is. Client-driven priority inheritance keeps the decoy's request flood at the decoy's own low priority.
- **secpol.** One type per program, a custom class `edr { read export erase }`, `derive_type` + `secpol_transition_type()` privilege drops (edr-mgr to `edrmgr_run_t`, the recorder to `edr_run_t`), `secpol_resmgr_attach()`, the `signal` ability withheld from every Amber type, secure mode with a learned platform policy on the hardened image, and `secpolcompile` lint on every build.
- **QNX Trusted Disk and pathtrust.** `mkqnximage --qtd=yes --pathtrust=yes`: `/system` with every Amber program and the pinned recorder public key is signed at build time and mounted read-only; untrusted code copied to `/data` cannot run.
- **Real time.** `SCHED_FIFO` 63, `mlockall` with the `mem_lock` ability granted through secpol, SLM runmask and `ThreadCtl(_NTO_TCTL_RUNMASK)` to share one core with the attacker on purpose, `ClockCycles()` for the deadline verdicts.
- **Power-Safe filesystem.** fs-qnx6 on a raw disk mounted `sync=mandatory,icheck=enable`, checked with `chkqnx6fs` before mount, tested with 110 power cuts.
- **SLM, slogger2, mkqnximage.** SLM starts each component with its user, groups, type and runmask, waits for the evidence disk and boot check, and restarts what dies; slogger2 keeps a separate, rate-limited `denials` buffer; the whole image is built from local `mkqnximage` snippets.

## How we built it

C on QNX SDP 8.0 (`qcc`, `gcc_ntox86_64`, gcc 12.2.0, in an x86_64 Linux container), x86_64 QEMU images built with `mkqnximage` from local snippets (`image/build-image.sh`, `image/snippets/`, policy linted with `secpolcompile`; `PROFILE=hardened` adds QTD, pathtrust and the secure policy), started and supervised by SLM. Monocypher (vendored) for BLAKE2b and EdDSA. Host tools: `host/demo.sh`, the plug-pull harness (`host/qemu/plug-pull.sh`, `host/qemu/campaign.sh`, `host/plug-pull/score.py`, `host/plug-pull/campaign.py`), `host/edr-reader` (plain Node.js, local Ollama with qwen2.5:3b) and a dashboard (plain Node.js server `host/server.mjs` with vanilla HTML/JS). CI runs `make check` with `-Werror` on macOS and Linux, AddressSanitizer/UBSan, the clang static analyzer and a libFuzzer run of the verifier. Build/run steps: https://github.com/luvudeshi/amber-qnx#build-and-run

## Evidence of QNX use

Each row names the file and function and output a judge can check (commands run on the target as root, `host/qemu/target.sh ssh '<command>'`). Output shows counts and PASS/FAIL only. Full list: `docs/qnx-evidence.md`.

| QNX feature | File : function | Output that proves it |
|---|---|---|
| Runs on QNX 8.0 | `image/build-image.sh` (`mkqnximage` + `image/snippets/`) | `uname -a` on the target shows QNX 8.0; console shows `amber-verify: PASS` and `edr-recorder: armed` |
| Timer pulse + private channel | `src/common/platform.c`: `plat_ticker_start()`, `plat_ticker_wait()` | `pidin -p edr-recorder` shows the thread in `RECEIVE` between ticks |
| Real-time priority + CPU pinning | `platform.c`: `plat_rt_setup()` (`SCHED_FIFO` 63, `mlockall`); `image/snippets/slm.amber` `<SLM:runmask>`; `src/decoy-infotainment/main.c`: `burner()` (`ThreadCtl(_NTO_TCTL_RUNMASK)`) | `pidin -f ab_pUVn` shows `63f` (`edr_run_t 63f` on the hardened image); `pidin -p edr-recorder rmasks` shows `0x00000001` |
| Deadline and tick counts | `platform.c`: `plat_ticker_wait()` (per tick); `src/edr-recorder/main.c`: `commits_on_time` (per phase-1 seal); `docs/evidence/rt-control/` | Phase-1 seals in the power-cut campaigns: 94 of 94 logged verdicts on time. Ticks with CPU 0 fully loaded below the recorder: 10 of 10 crashes recorded, 8 of 17,795 ticks late. Negative control, recorder moved below the load: 0 of 10 crashes recorded |
| qnx6 `sync=mandatory` evidence disk | `image/snippets/system_files.amber`: `amber-edr-mount`; `host/qemu/provision-edr-disk.sh` | `df -g /data/edr` shows `sync=mandatory,icheck=enable` |
| Two-step commit + seal | `src/common/recorder.c`: `recorder_commit()`; `src/common/edr_record.c`: `edr_record_seal()`; `src/common/edr_store.c`: `edr_store_commit()`, `write_replace()`, `fsync_dir()` | Listing shows `event_N_pre.edr` and `event_N_full.edr` for one event |
| Power-cut survival | `host/qemu/plug-pull.sh` (`kill -9` on QEMU after `CRASH_START`), `host/qemu/campaign.sh`, `host/plug-pull/score.py`; results in `docs/evidence/plug-pull-*` | 4 campaigns, 110 cuts: 0 corrupt, 0 absent, 33 pre-only, 77 full; `chkqnx6fs`, boot check and `edr-verify` PASS after every cut. Newest campaign (plug-pull-20-v3) on record format 3 |
| Signed hash chain, pinned key (format 3) | `edr_record.c`: `edr_record_seal()` (`crypto_eddsa_sign`), `edr_record_check()`; `edr_store.c`: `edr_store_verify_all()`, `edr_store_tombstone()`; `src/edr-verify/main.c` (`-k`/`-K`) | Verifier PASS on every record; an altered record gives `hash mismatch (record altered)`; a forged tombstone (`mkrecords --forge-erase`) is rejected |
| Resource manager `/dev/edr` + typed devctl | `src/edr-mgr/main.c`: `edr_open()`, `edr_read()`, `edr_devctl()`; `src/common/edr_mgr_api.h` | `rm /dev/edr/1` says "Read-only file system"; `edr-ctl info 1` |
| secpol class `edr`, types, privilege drop | `image/policy/amber.pol` (`class edr`, `edr_t`, `infot_t`, `derive_type`); `edr-mgr/main.c`: `check_perm()`, `log_refusal()` | `on -T infot_t -u 1000:1000 cat /dev/edr/list` fails with `EPERM`; `pidin -f ab_pUVn` shows `edrmgr_run_t` |
| Hardened image: QTD, pathtrust, secure mode | `image/build-image.sh` (`PROFILE=hardened`); `image/policy/platform-learned.pol`; `decoy-infotainment/main.c`: `attack_payload()` | `df -g /system` shows `[noatime, rdonly, trusted]`; `/proc/config` shows `pathtrust:1`; root's `edr-ctl erase 1` logs `DENIED erase 1: no edr:erase (... user_root_t)` |
| Tamper wall | `decoy-infotainment/main.c` (`mech=` tag per attempt), `slog2info -b decoy` | Hardened image: 153 of 153 attempts denied across 11 kinds, each tile naming the mechanism (file permissions, secpol `edr` class, withheld `signal` ability, read-only `/system`, pathtrust) |
| AI reader + citation checker (host) | `host/edr-reader/reader.mjs`: `checkSentence()`, `checkNarrative()`; tests `host/edr-reader/test-citations.mjs` | Each sentence carries citations; a removed sentence is shown struck through with its reason |
| End to end | `host/demo.sh` (checks VM, dashboard, records, Ollama), then `host/demo.sh scenes highway frontal` | `host/demo.sh` reports every check `ok` or `fix`; the crash lands on the dashboard shelf as a sealed, verified record |

## Part 563 coverage

Implemented as 49 CFR 563 defines them: the trigger (8 km/h within 150 ms, the rule's figure), the continuously running **time zero** and **end of event**, the 0 to 250 ms delta-V curve, maximum delta-V and its time, and locking of airbag-level events. In the hardened image's frontal crash the maximum delta-V is **−37.7 km/h at 110 ms** after time zero (simulated event data). The 20 s pre-crash window at 10 Hz (the 2024 amendment) holds speed, accelerator, brake, belt and airbag lamp. Table I: 9 of 14 elements recorded, "complete file recorded" partial; **not implemented**: ignition cycle at download, frontal airbag time to deploy, multi-event number, time from event 1 to 2, and Part 563's format rules (ranges, accuracy, resolution); no standard download tool. Every value comes from a simulated car. Mapping: `docs/part563-mapping.md`.

## How Amber meets the judging criteria

**Technological Implementation.** Amber depends on QNX throughout: message passing (timer pulses, a `resmgr` for `/dev/edr` with typed `devctl`), `secpol` types, a custom class and privilege drops, QTD and pathtrust on the hardened image, `SCHED_FIFO` with runmask pinning, the power-safe `qnx6` filesystem, SLM and slogger2. We tested the filesystem's guarantee by cutting the power during writes. *Proof:* 110 cuts, 0 corrupt, chain PASS; each feature has a file:function row in the Evidence table.

**Design.** A complete flow an investigator would recognise: record, seal, survive the cut, verify, explain. One command checks the setup; one dashboard shows it. *Proof:* the video, recorded on the hardened image; dashboard and architecture diagram in the README (https://github.com/luvudeshi/amber-qnx#architecture, `docs/architecture.md`, `docs/safety-case.md`).

**Potential Impact.** US and EU rules now demand more crash data and tamper protection, while software-defined vehicles put the recorder next to non-safety code. Amber is a reference design for that recorder, aimed at Tier-1 EDR and airbag-module suppliers, fleet telematics and crash reconstruction teams. *Proof:* the regulation sources below, the Part 563 mapping, and 153 of 153 tamper attempts denied by the OS on the same core.

**Innovation & AI Creativity.** We treat the record as evidence, not a log file: power-cut tested, checkable offline against a pinned key, guarded by OS policy down to a signed read-only system partition. AI runs only after the record is sealed and verified, with every sentence tied to a signed field. *Proof:* the checker's struck-through sentences; all AI code lives in `host/`, none on the target.

## Challenges we ran into

- A repeatable power-cut test against QEMU. It caught a real bug: the recorder appended its phase-1 verdict to `commit.log` without an `fsync`, so a cut could lose the newest line (16 of the first 70 runs). With the line synced, every run of the next two campaigns logged its verdict.
- A `secpol` policy that blocks the decoy without blocking the recorder's own startup, then a secure-mode policy for the whole platform. `secpol` has no rule naming the target's type for signals, so the `kill` is stopped by separate users plus a policy that never grants the `signal` ability.
- Showing real-time behaviour without publishing timings (the QNX licence forbids it). Per-tick on-time/late counts and a negative control proved clearer anyway.
- A record format a code reader could not cheat: format 2 accepted a forged tombstone that cleared the lock; format 3 binds the flags into the signed header hash.
- Three people and several AI agents on one repo and one shared QEMU VM.

## Accomplishments that we're proud of

- 110 power cuts, 0 corrupt records.
- 153 of 153 tamper attempts denied on the hardened image, each by a named QNX mechanism.
- An investigator summary in which every sentence cites the signed record.

## What we learned

- A power-safe filesystem protects the filesystem, not your record format. Only cutting the power showed whether our write order was right.
- `secpol` turns isolation into a policy file a reviewer can read, instead of app code; QTD and pathtrust close the gaps that policy alone leaves.
- Part 563's time-zero rule matters. Our first recorder started the clock at the trigger window, which folded pre-impact braking into the maximum delta-V. We switched to the rule's own continuously running time zero.

## Limits and what's next

- Root is still trusted for the key: on the hardened image root cannot change `/system` or the policy, or erase through `/dev/edr`, and a replaced key fails against the pinned one, but root (or anyone with the disk) can still read the private signing key. The IFS is not verified (QEMU has no secure boot), and the secure policy's platform rules were learned from the demo paths, not designed.
- Deleting the newest event looks like a power cut: a cut-off tail is not detected.
- The power-cut campaigns ran on the open image; the hardened image came through one manual cut with `amber-verify: PASS`. Killing QEMU does not model a disk's write cache, a brown-out or a torn sector; real hardware needs a physical cut rig. Amber has run only on x86_64 QEMU, with a simulated car.
- Next: the private key in a secure element; a monotonic counter outside the store to catch a cut-off tail; the missing Part 563 elements and format rules; aarch64 hardware.

## Built with

`qnx-8.0` · `qnx-sdp` · `qcc` · `mkqnximage` · `qemu` · `qnx6` · `secpol` · `qtd` · `pathtrust` · `resmgr` · `slm` · `c` · `monocypher` · `bash` · `python` · `node.js` · `javascript` · `ollama` · `qwen2.5`

## Links

- Repo (Apache-2.0): https://github.com/luvudeshi/amber-qnx <PLACEHOLDER P29: make the repo public, then delete this tag>
- Build/run (QNX 8.0, x86_64 QEMU, QNX SDP 8.0 toolchain): https://github.com/luvudeshi/amber-qnx#build-and-run
- Video: <PLACEHOLDER P30: YouTube URL>

## Sources

- 49 CFR Part 563: https://www.ecfr.gov/current/title-49/subtitle-B/chapter-V/part-563
- NHTSA final rule, 89 FR 102810 (Dec 18 2024): https://www.govinfo.gov/content/pkg/FR-2024-12-18/html/2024-29862.htm
- NHTSA NPRM, 90 FR 54619 (Nov 28 2025): https://www.govinfo.gov/content/pkg/FR-2025-11-28/html/2025-21506.htm
- NHTSA final rule, FR Doc. 2026-09849 (May 18 2026), phase-in 2028 to 2031: https://www.govinfo.gov/content/pkg/FR-2026-05-18/html/2026-09849.htm
- EU Delegated Regulation 2022/545 (cars and vans; tamper protection): https://eur-lex.europa.eu/eli/reg_del/2022/545/oj/eng
- EU Delegated Regulation 2024/2220 (buses and trucks): https://eur-lex.europa.eu/eli/reg_del/2024/2220/oj/eng
- CES 2026, QNX SDV showcase: https://autotechinsight.spglobal.com/news/5285541/ces-2026-qnx-to-showcase-sdv-and-cockpit-innovations
- CES 2026, QNX and Vector Alloy Kore: https://autotechinsight.spglobal.com/news/5286088/ces-2026-qnx-and-vector-introduce-alloy-kore-platform-for-software-defined-vehicles
