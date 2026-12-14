# Devpost write-up: Amber (QNX Global Hackathon, Automotive & Mobility)

> Team-only notes sit above the "PASTE INTO DEVPOST" line. Everything below it goes into the Devpost description.
> Licence 4.6(i): **no timing, latency, jitter, throughput or performance numbers** anywhere (text, images, video, dashboard screenshots). Counts and on-time/late verdicts only. The only durations allowed are the quoted NHTSA requirement (5 s / 20 s, 10 Hz), always labelled as the law's.
> Licence 4.6(g): no QNX SDP headers or binaries in the repo or attachments.
> Deadline: Dec 15 2026, 2:00 PM ET (1:00 PM CST). Before pasting: search for `PLACEHOLDER` and expect 0 hits.

## Fill-in guide (team only, do not paste)

Every placeholder carries a tag (`P1` to `P30`); the same tag appears in video.md. Run the commands from the repo root (adjust `src/` to wherever the target C code lives). If the answer is "not in this submission", delete the sentence rather than leave a vague claim.

**A. Power-cut campaign and recovery** (`host/`, campaign logs)
`grep -rniE 'cut|campaign|corrupt' host/ | head -50` · `ls host/ logs/ results/ 2>/dev/null`
1. **P1** total power cuts in the final rebuild campaign (WS5; fallback: the earlier 90).
2. **P2** corrupt records in that campaign (expected 0).
3. **P3** cut mechanism and script, e.g. `host/cut.sh` (SIGKILL on QEMU or monitor `quit`).
4. **P4** recovery behaviour after a cut: confirm "valid pre-record or absent" against the recovery function (`grep -rniE 'recover|replay|scan_chain' src/`).
5. **P5** one real bug the campaign caught (`git log --oneline -i --grep 'cut' --grep 'torn' --grep 'recover' --grep 'fsync'`).

**B. Recorder: commit, flush, scheduling** (target C code)
`grep -rnE 'fsync|fdatasync|O_SYNC|O_DSYNC|rename\(' src/` · `grep -rniE 'pre_?record|seal|commit' src/`
`grep -rnE 'ThreadCtl|RUNMASK|pthread_setschedparam|SchedSet|SCHED_FIFO|SCHED_RR' src/`
6. **P6** file:function for pre-record write, full-record write, flush and seal.
7. **P7** scheduling policy + priority, and the runmask call site.
8. **P8** path of the `pidin` log/screenshot showing priority and runmask.

**C. On-time / late counts (WS4)**
`grep -rniE 'on_?time|late|missed|deadline|negative' src/ host/`
9. **P9** file:function that counts deadlines.
10. **P10** on-time / late / missed counts from the normal run.
11. **P11** how the control run is starved (de-prioritised or overloaded) and its late count (must be > 0).

**D. Storage, image, toolchain** (build files, startup scripts)
`find . -name '*.build' -o -name 'mkqnximage*'` · `grep -rnE 'qnx6|sync=mandatory|mkqnx6fs|mount ' .` · `grep -rnE 'qcc|-V ?gcc_nto' Makefile* CMakeLists.txt build/ 2>/dev/null`
12. **P12** image build file / mkqnximage options.
13. **P13** mount line for the qnx6 `sync=mandatory` evidence disk.
14. **P14** exact `qcc` variant (e.g. `-Vgcc_ntox86_64`).
15. **P15** path of the `uname -a` log or screenshot from the target.

**E. secpol isolation**
`find . -iname '*secpol*' -o -iname '*.pol'` · `grep -rnwE 'edr' $(find . -iname '*secpol*')` · `grep -rnE 'secpol|on -T|posix_spawn' src/ host/ scripts/ 2>/dev/null`
16. **P16** policy file path + line defining type `edr`.
17. **P17** how the recorder is launched under type `edr` (startup script or file:function).
18. **P18** decoy process file and the exact denial lines for open, write, kill (crop `slog2info` timestamps).
19. **P19** hardened image status (secure secpol, signed read-only `/system`, privilege drop): landed or not. Decides the root-attacker sentence.

**F. Crypto**
`grep -rnE 'crypto_eddsa|crypto_sign|crypto_ed25519|crypto_blake2b' src/ host/` · `grep -rniE 'pubkey|public_key|pinned' src/ host/`
20. **P20** sign and verify file:function; where the public key is pinned.
21. **P21** tamper demo: the verifier's FAIL line after a flipped byte.

**G. Host tools** (`host/`)
`ls host/ host/edr-reader` · `grep -rniE 'anthropic|openai|ollama|model' host/edr-reader` · `cat host/*/package.json 2>/dev/null | head` · `bash host/demo.sh --help`
22. **P22** citation-checker function, plus one accepted and one rejected example.
23. **P23** edr-reader language and LLM/model; what it does offline.
24. **P24** dashboard stack, URL/port (8563 is reserved on the shared VM) and CSS selectors for its timing fields, scorecard tab and denial log (video.md Playwright script).
25. **P25** exact `host/demo.sh` invocation and its last lines of output (no timings).

**H. Workstream status** (`gh issue list --state all`)
26. **P26** Part 563 realism (WS3): which Table I elements are simulated, trigger logic, deployment-record locking; one lesson learned.
27. **P27** investigator CDR-style report page (WS7): link/screenshot, or delete the clause.
28. **P28** real hardware board, if any; else delete the clause.

**I. Links** (GitHub, YouTube)
29. **P29** public repo URL, licence name shown in About, README build/run anchor, README architecture diagram + safety-case links.
30. **P30** YouTube URL; codelab URL (optional bonus).

## Still open (team only): read from luvudeshi/amber-qnx @ 83bf0d7 on 2026-12-14

Filled from the repo: P1-P7, P9, P12-P14, P16, P17, P19-P21, P23, P26-P28, most of P18/P22/P24/P29. Still `PLACEHOLDER`:
- **P8, P15**: no committed `pidin` or `uname -a` log/screenshot in the repo (README gives only the proof commands). Capture on the target, crop timestamps, commit (e.g. under `docs/evidence/`).
- **P10**: per-tick `ticks_late` / `ticks_missed` counts not published yet (README:68 and qnx-evidence.md:63 still carry the "WS4" placeholder). The published counts are per-commit phase-1 verdicts: 74 on time, 0 late, 16 not logged in 90 cuts.
- **P11**: no starved-control-run late count in the repo. The repo's negative control is `edr-recorder -P <low>` below a CPU hog and a root busy loop that raised `samples_overrun`, with no count published.
- **P18**: decoy console format is known (`decoy: <action> -> EPERM (blocked)`), but no captured run output is committed.
- **P22**: no accepted and rejected example sentences quoted from a real run.
- **P24**: check `#scn-clock` and `#slowmo-ms` are the only timing fields before recording.
- **P25**: no captured `host/demo.sh` output in the repo.
- **P29**: repo is still private. Make it public before submitting. Licence = Apache-2.0.
- **P30**: YouTube URL (README "Demo video" says it is added at submission); codelab URL.

Draft claims corrected to match the repo: secpol type is `edr_t` (plus a custom class `edr`), not `edr`. The recorder shares CPU 0 with the decoy's burner, not "its own core". The kill and direct-file attacks are stopped by POSIX uid/file permissions (plus secpol never granting `signal`), and `/dev/edr` reads are stopped by secpol, not "secpol refused all three". `/dev/edr` resource manager already exists, so it is out of "Next". `host/demo.sh` sets up the demo and `scenes` drives it; it does not run the whole story by itself. On the target, 0 of 90 cuts were "absent" (68 full, 22 pre-only); the absent case is host-tested only. The 90 cuts ran on the recorder before the Part 563 time-zero change (c257e1b). Signatures are Monocypher EdDSA (`crypto_eddsa_sign`, BLAKE2b), not standard Ed25519. The image is not hardened: root, uid `edr` or the disk can re-sign the chain, and a cut-off tail is not detected.

## Project name

**Amber: the crash recorder that survives the crash** (replaces "Untitled"; README title is "Amber: a crash recorder that survives the crash"). Alternatives: "Amber EDR: tamper-evident black box for software-defined vehicles"; "Amber: sealed crash evidence on QNX 8.0".

## Tagline (200 characters max)

> A vehicle crash recorder on QNX 8.0. Cut the power mid-write and the evidence still verifies. A rogue app on the same chip is denied by the OS.

(143 characters. Re-count after any edit.)

---

------------------------------ PASTE INTO DEVPOST BELOW THIS LINE ------------------------------

## In 15 seconds

We cut the power to a QNX 8.0 crash recorder (by killing its QEMU VM) just after a crash started, 90 times in three campaigns. After every reboot the evidence still verified: 0 corrupt records. Then a rogue infotainment process on the same machine tried to read the evidence, overwrite it and kill the recorder. QNX refused all three: the `secpol` policy, file permissions and the kernel's signal rules.

## Inspiration

After a crash, the car's event data recorder (EDR) is often the only neutral witness, and the rules are tightening. NHTSA's latest rule raises required pre-crash data from 5 to 20 seconds at 10 samples a second (phased in from 2028). The EU has required EDRs in new cars since 2024, with crash data protected against tampering. And in software-defined vehicles the recorder shares a chip with infotainment and AI. It must keep more data, survive losing power mid-write, and show nothing else on that chip changed the record. Guaranteed scheduling, a power-safe filesystem and OS-enforced isolation are what QNX is built for.

## What it does

Amber is a crash recorder running on QNX 8.0 (x86_64 QEMU target).

- **Writes each crash in two steps.** At the trigger a sealed phase-1 record (`event_N_pre.edr`), then the full record (`event_N_full.edr`) once the crash pulse is captured. Each record is signed (EdDSA, Monocypher) and carries the hash of the record before it, so editing one, or deleting one from the middle, breaks the chain.
- **Survives power loss mid-write.** Records go to a QNX power-safe (`qnx6`) disk mounted so every flush really reaches storage. Each commit writes a temp file, `fsync`s it, renames it into place and `fsync`s the directory. At boot `edr-verify` sorts every interrupted crash into one of three outcomes: absent, phase-1 intact or full intact. Anything else counts as corrupt. In all 90 cuts the phase-1 record was already on disk (68 full, 22 pre-only); the absent case is covered by host tests.
- **Locks other software out.** The recorder runs as its own user and secpol type `edr_t`; the evidence is served only through a read-only resource manager, `/dev/edr`, guarded by a custom secpol class `edr { read export erase }`. A decoy infotainment process (type `infot_t`) is denied reading, writing, erasing, stealing the signing key and killing the recorder, and every denial is logged to slogger2.
- **Reports every deadline as on time or late.** The recorder runs at `SCHED_FIFO` 63 with memory locked, woken by a QNX timer pulse, and is pinned to CPU 0 together with the decoy's CPU burner, so the priority scheduler, not a spare core, protects it. Every phase-1 commit is logged as on time or late, and every tick as on time, late or missed.
- **Explains the record to investigators.** A host-side AI reader verifies the record first, then a small local model (qwen2.5:3b via Ollama) writes a plain-English summary from 28 numbered facts; a citation checker drops any sentence without a valid citation or with a number its cited fact does not hold. With no model available it falls back to a checked template narrative. No AI runs on the vehicle side.
- **One command, one screen.** `host/demo.sh` checks the QNX VM, starts the dashboard and checks the AI model; `host/demo.sh scenes highway hard-brake frontal` then drives the crashes on cue. The dashboard (`host/server.mjs`) shows the live car, sealed records, one record's investigation, the AI reconstruction, the power-cut results and every tamper attempt.

## How we built it

C on QNX SDP 8.0 (`qcc`, `gcc_ntox86_64`, gcc 12.2.0, in an x86_64 Linux container), x86_64 QEMU image built with `mkqnximage` from local snippets (`image/build-image.sh`, `image/snippets/`, policy linted with `secpolcompile`), started and supervised by SLM. Monocypher (vendored) for BLAKE2b and EdDSA. Host tools: `host/demo.sh`, the plug-pull harness (`host/qemu/plug-pull.sh`, `host/qemu/campaign.sh`, `host/plug-pull/score.py`), `host/edr-reader` (plain Node.js, local Ollama with qwen2.5:3b) and a dashboard (plain Node.js server `host/server.mjs` with vanilla HTML/JS, port 8563). Build/run steps: https://github.com/luvudeshi/amber-qnx#build-and-run

## Evidence of QNX use

Each row names the file and function (linked at the submitted commit) and output a judge can check. Output shows counts and PASS/FAIL only.

| QNX feature | File : function | Output that proves it |
|---|---|---|
| Runs on QNX 8.0 | `image/build-image.sh` (`mkqnximage` + `image/snippets/`) | `uname -a` on target shows QNX 8.0 <PLACEHOLDER P15: log> |
| Real-time priority + CPU pinning | `src/common/platform.c`: `plat_rt_setup()` (`SCHED_FIFO` 63, `mlockall`); `image/snippets/slm.amber` `<SLM:runmask>` for `amber-recorder`; `src/decoy-infotainment/main.c`: `burner()` (`ThreadCtl(_NTO_TCTL_RUNMASK)`) | `pidin -f ab_pUVn` shows `63f`; `pidin -p edr-recorder rmasks` shows `0x00000001` <PLACEHOLDER P8: log> |
| Deadline counts | `src/common/platform.c`: `plat_ticker_wait()` (per tick); `src/edr-recorder/main.c`: `log_commit()` (phase-1 commit to `commit.log`) | Phase-1 commits in the power-cut campaigns: 74 on time, 0 late (16 not logged before the `commit.log` fix); per tick: on time <PLACEHOLDER P10: n>, late <PLACEHOLDER P10: n>, missed <PLACEHOLDER P10: n>; control run late <PLACEHOLDER P11: n> |
| qnx6 `sync=mandatory` disk | `amber-edr-mount` in `image/snippets/system_files.amber`; disk made by `host/qemu/provision-edr-disk.sh` | `mount` on target shows qnx6 with `sync=mandatory` (campaign disk: raw qnx6, `sync=mandatory`, `icheck=enable`) |
| Two-step commit + seal | `src/common/recorder.c`: `recorder_commit()`; `src/common/edr_record.c`: `edr_record_seal()`; `src/common/edr_store.c`: `edr_store_commit()`, `write_replace()` (tmp, `fsync`, `rename`, directory `fsync`) | Listing shows `event_N_pre.edr` and `event_N_full.edr` for one event |
| Power-cut survival | `host/qemu/plug-pull.sh` (`kill -9` QEMU after `CRASH_START`), `host/qemu/campaign.sh`, `host/plug-pull/score.py`: `classify()`; results in `docs/evidence/` | 3 campaigns, 90 cuts: 0 corrupt, 0 absent, 22 pre-only, 68 full; `chkqnx6fs`, boot check and `edr-verify` PASS after every cut |
| Signed hash chain, pinned key | `src/common/edr_record.c`: `edr_record_seal()` (`crypto_eddsa_sign`), `edr_record_check()`; `src/common/edr_store.c`: `edr_store_verify_all()`, `edr_pubkey_load()`; `src/edr-verify/main.c` (`-k`/`-K` pin `<dir>/pubkey`) | Verifier PASS on every record; an altered record gives `hash mismatch (record altered)` |
| secpol type `edr_t`, class `edr` | `image/policy/amber.pol`:31 (`type edr_t`), :22 (`class edr { read export erase }`), :34 (`infot_t`); `src/edr-mgr/main.c`: `check_perm()`, `log_refusal()` | Decoy lines `decoy: <action> -> EPERM (blocked)`; `slog2info -b edr_mgr` denials <PLACEHOLDER P18: captured lines> |
| Recorder launched as `edr_t` | `image/snippets/slm.amber` (`amber-recorder`); without SLM `image/snippets/post_start.~90.amber`:10 (`on -u edr ... -C 0 -T edr_t`) | `pidin -f ab_pUVn` shows the recorder as `edr_t` |
| AI reader + citation checker (host) | `host/edr-reader/reader.mjs`: `checkSentence()`, `checkNarrative()`; tests `host/edr-reader/test-citations.mjs` | Uncited sentence rejected, cited one accepted <PLACEHOLDER P22: example sentences> |
| End to end | `host/demo.sh`, then `host/demo.sh scenes highway hard-brake frontal` | <PLACEHOLDER P25: last lines of output> |

## How Amber meets the judging criteria

**Technological Implementation.** Amber depends on QNX throughout: the power-safe `qnx6` filesystem, `SCHED_FIFO` scheduling with timer pulses and runmask pinning, a `resmgr` for `/dev/edr`, `secpol` types and a custom class, SLM supervision and slogger2. We tested the filesystem's guarantee by cutting the power during writes. *Proof:* 90 cuts, 0 corrupt, chain PASS; each feature has a file:function row in the Evidence table.

**Design.** A complete flow an investigator would recognise: record, seal, survive the cut, verify, explain. One command runs it; one dashboard shows it. *Proof:* `host/demo.sh` end to end in the video; dashboard and architecture diagram in the README (https://github.com/luvudeshi/amber-qnx#architecture, `docs/architecture.md`, `docs/safety-case.md`).

**Potential Impact.** US and EU rules now demand more crash data and tamper protection, while software-defined vehicles put the recorder next to non-safety code. Amber is a reference design for that recorder, aimed at Tier-1 EDR and airbag-module suppliers, fleet telematics and crash reconstruction teams. *Proof:* the regulation sources below, and the decoy denied by OS policy on the same target.

**Innovation & AI Creativity.** We treat the record as evidence, not a log file: power-cut tested, checkable offline with the public key, guarded by OS policy. AI runs only after the record is sealed, with every sentence tied to a signed field. *Proof:* the rejected uncited sentence in the demo; all AI code lives in `host/`, none on the target.

## Challenges we ran into

- A repeatable power-cut test against QEMU. It caught a real bug: the recorder appended its phase-1 verdict to `commit.log` without an `fsync`, so a cut could lose the newest line (16 of the first 70 runs). With the line synced, all 20 runs of the next campaign logged their verdict.
- A `secpol` policy that blocks the decoy without blocking the recorder's own startup. `secpol` has no rule naming the target's type for signals, so the `kill` is stopped by separate users plus a policy that never grants the `signal` ability.
- Showing real-time behaviour without publishing timings (the QNX licence forbids it). On-time/late counts proved clearer anyway.
- Three people and several AI agents on one repo and one shared QEMU VM.

## Accomplishments that we're proud of

- 90 power cuts, 0 corrupt records, and a decoy the OS stops cold.
- An investigator summary in which every sentence cites the signed record.

## What we learned

- A power-safe filesystem protects the filesystem, not your record format. Only cutting the power showed whether our write order was right.
- `secpol` turns isolation into a policy file a reviewer can read, instead of app code.
- Part 563's time-zero rule matters. Our first recorder started the clock at the trigger window, which folded pre-impact braking into the maximum delta-V. We switched to the rule's own continuously running time zero.

## Limits and what's next

- The demo image is not hardened against a root attacker. `secpol` runs in open mode, and the signing key is created on the target, so root, uid `edr` or someone with the disk could re-sign the chain, and deleting the newest event looks like a power cut. The chain still exposes edits by anyone else. Production keys belong in a secure element, with the public key read-only in the IFS.
- Killing QEMU does not model a disk's write cache, a brown-out or a torn sector; real hardware needs a physical cut rig. Amber has run only on x86_64 QEMU so far.
- Next: full Part 563 data set (today, from a simulated car: 10 of the 14 Table I elements; not yet ignition cycle at download, airbag deployment time, multi-event count or time between events; format rules not checked); a monotonic counter outside the store to catch a cut-off tail; adaptive partitioning; aarch64 hardware.

## Built with

`qnx-8.0` · `qnx-sdp` · `qcc` · `mkqnximage` · `qemu` · `qnx6` · `secpol` · `slm` · `c` · `monocypher` · `bash` · `python` · `node.js` · `javascript` · `ollama` · `qwen2.5`

## Links

- Repo (Apache-2.0): https://github.com/luvudeshi/amber-qnx <PLACEHOLDER P29: make the repo public, then delete this tag>
- Build/run (QNX 8.0, x86_64 QEMU, QNX SDP 8.0 toolchain): https://github.com/luvudeshi/amber-qnx#build-and-run
- Video: <PLACEHOLDER P30: YouTube URL>
- Codelab (optional): <PLACEHOLDER P30: URL>

## Sources

- 49 CFR Part 563: https://www.ecfr.gov/current/title-49/subtitle-B/chapter-V/part-563
- NHTSA final rule, 89 FR 102810 (Dec 18 2024): https://www.govinfo.gov/content/pkg/FR-2024-12-18/html/2024-29862.htm
- NHTSA NPRM, 90 FR 54619 (Nov 28 2025): https://www.govinfo.gov/content/pkg/FR-2025-11-28/html/2025-21506.htm
- NHTSA final rule, FR Doc. 2026-09849 (May 18 2026), phase-in 2028 to 2031: https://www.govinfo.gov/content/pkg/FR-2026-05-18/html/2026-09849.htm
- EU Delegated Regulation 2022/545 (cars and vans; tamper protection): https://eur-lex.europa.eu/eli/reg_del/2022/545/oj/eng
- EU Delegated Regulation 2024/2220 (buses and trucks): https://eur-lex.europa.eu/eli/reg_del/2024/2220/oj/eng
- CES 2026, QNX SDV showcase: https://autotechinsight.spglobal.com/news/5285541/ces-2026-qnx-to-showcase-sdv-and-cockpit-innovations
- CES 2026, QNX and Vector Alloy Kore: https://autotechinsight.spglobal.com/news/5286088/ces-2026-qnx-and-vector-introduce-alloy-kore-platform-for-software-defined-vehicles
