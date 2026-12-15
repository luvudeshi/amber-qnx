# Devpost "About the project": paste-ready

> Paste everything below the line into Devpost's "About the project" box (it takes Markdown). Facts match `docs/submission/devpost.md` and the README numbers strip. Licence 4.6(i): counts and on-time/late verdicts only, no measured times. Before pasting, replace the two `<...>` links (YouTube URL, and make the repo public).

---

**110 power cuts in the middle of a crash, 0 corrupt records. 153 of 153 attacks from a rogue app on the same CPU core, denied.**

## Inspiration

When a car crashes, its event data recorder, the car's "black box", is often the only neutral witness of what happened. Investigators, courts and insurers all lean on it. And the rules are getting stricter: the latest US rule raises the pre-crash data a recorder must keep from 5 to 20 seconds at 10 samples a second (phased in from 2028), and the EU now requires recorders in new cars, with the data protected against tampering.

Here's the catch. A crash is exactly the moment the car can lose power, and in a software-defined vehicle the recorder now shares a chip with infotainment and AI apps. So the recorder has to save the crash on time, survive losing power halfway through writing it, and prove that nothing else on that chip touched the record. On QNX these aren't add-ons: the scheduler guarantees the recorder's priority, the Power-Safe filesystem keeps writes all-or-nothing, and the microkernel makes the evidence store just another server that the kernel's security policy (secpol) guards. So we built the recorder on QNX 8.0. It's a reference design for the people who build and use these recorders: Tier-1 airbag and EDR module suppliers, fleet telematics teams and crash-reconstruction investigators.

## What it does

Amber is a crash recorder running on QNX 8.0, in a QEMU virtual machine, with a simulated car feeding it data.

**It watches the car all the time.** The car's sensors (speed, acceleration, steering, accelerator, brakes, seatbelt and the airbag warning lamp) stream in 100 times a second. Amber keeps the last 20 seconds in memory that's never swapped out, and writes no record until there's a real crash. Hard braking alone isn't a crash, so it isn't recorded.

**It seals the crash right away.** When the speed changes by 8 km/h within 150 ms (Part 563's crash trigger), Amber seals the pre-crash record against a 100 ms deadline. Then it records the impact itself and writes the complete record. Crashes over a simulated airbag threshold (25 km/h) are locked so they can't be overwritten. It records 9 of the 14 data elements Part 563 requires, and 1 more partly. Every record is signed and chained to the one before, so editing a record, re-signing it with another key or deleting one from the middle is caught.

**It survives the power cut.** We killed the whole virtual machine in the middle of a crash 110 times, across four test campaigns on the standard (open) image. After every reboot, a boot check verified the evidence: 0 corrupt records. Every crash record was there, either complete or with its sealed pre-crash part, and every pre-crash seal that was logged was on time (94 of 94; 16 early runs lost that log line to a bug we then fixed).

**It shuts out other software.** A deliberately hostile "infotainment" app runs on the same CPU core and keeps attacking: it tries to read, delete, rewrite and erase records, steal the signing key, spoof the car's data, kill the recorder, replace the recorder's program and run copied code. On our hardened image QNX denied all 153 attempts, of 11 different kinds. Even root's login can read records through `/dev/edr` but can't erase them. The dashboard's tamper wall shows each attempt and which QNX mechanism stopped it.

**It explains the crash to an investigator.** Opening a record checks its signature and chain first. Then a small AI model (qwen2.5:3b through Ollama), running locally on the investigator's computer, writes a plain-English account of what happened, and every sentence has to cite facts from the record. A checker strikes out any sentence the data doesn't back up and shows why. No AI runs inside the car's software.

**It's one product, start to finish.** One command (`host/demo.sh`) checks the whole setup. One dashboard shows the live car in a 3D crash hall, the crash replayed in slow motion from the sealed record, the shelf of sealed records, the investigation, the AI write-up, the power-cut results and the tamper wall. A printable Part 563 report goes in the case file. No QNX licence? `make demo` runs the same recorder code on a laptop.

## How we use QNX

Amber is built out of QNX features, not just on top of a POSIX layer:

- **Message passing.** The recorder sleeps on a private channel and is woken by a QNX timer pulse every tick. The records are served by our own resource manager, `/dev/edr`, with typed `devctl` commands. QNX attaches the caller's security type to every message, so a client can't lie about who it is.
- **Security policy (secpol).** Every program has its own type. We added a custom class, `edr { read export erase }`, that `/dev/edr` checks on every request. On the hardened image, programs drop their start-up privileges (the recorder goes from `edr_t` to `edr_run_t`). No Amber type is granted the `signal` ability, and each runs as its own user, so none can signal another. The hardened image runs secpol in secure mode.
- **QNX Trusted Disk and pathtrust.** On the hardened image, `/system` (every Amber program plus the pinned public key) is signed at build time and mounted read-only, and pathtrust stops code copied to `/data` from running.
- **Real time.** The recorder runs at `SCHED_FIFO` priority 63 with its memory locked, deliberately pinned to the same core as the attacker's CPU burner, so it's the scheduler, not a spare core, protecting it. Every pre-crash seal is logged as on time or late, and every tick as on time, late or missed. Proof by contrast: at its real priority the recorder captured 10 of 10 test crashes; moved below the attacker's load, 0 of 10.
- **Power-Safe filesystem.** Records live on their own `qnx6` disk mounted `sync=mandatory`, written with a temp file, `fsync`, rename and directory `fsync`, and tested with 110 power cuts.
- **SLM, slogger2 and mkqnximage.** SLM starts each component with its own user, type and CPU mask, waits for the evidence disk and the boot check, and restarts anything that dies. slogger2 keeps a separate buffer for denials. The whole image is built with `mkqnximage` from our own snippets.

## Evidence of QNX use

Commands run on the target as root (`host/qemu/target.sh ssh '<command>'`). Outputs are counts and PASS/FAIL only. Full list: `docs/qnx-evidence.md`.

| QNX feature | Where in the code | What you'll see |
|---|---|---|
| Runs on QNX 8.0 | `image/build-image.sh` (`mkqnximage` + `image/snippets/`) | `uname -a` shows QNX 8.0; the console shows `amber-verify: PASS` and `edr-recorder: armed` |
| Timer pulse on a private channel | `src/common/platform.c`: `plat_ticker_start()`, `plat_ticker_wait()` | `pidin -p edr-recorder` shows the thread in `RECEIVE` between ticks |
| Real-time priority and CPU pinning | `platform.c`: `plat_rt_setup()`; `image/snippets/slm.amber` runmask; `src/decoy-infotainment/main.c`: `burner()` | `pidin -f ab_pUVn` shows `63f` on the recorder (and `edr_run_t` on the hardened image) |
| Resource manager `/dev/edr` | `src/edr-mgr/main.c`: `edr_open()`, `edr_read()`, `edr_devctl()` | `rm /dev/edr/1` says "Read-only file system"; `edr-ctl info 1` |
| secpol class, types, privilege drop | `image/policy/amber.pol`; `edr-mgr/main.c`: `check_perm()` | `on -T infot_t -u 1000:1000 cat /dev/edr/list` fails with "Operation not permitted" |
| Hardened image: QTD, pathtrust, secure mode | `image/build-image.sh` (`PROFILE=hardened`); `image/policy/platform-learned.pol` | `df -g /system` shows `rdonly, trusted`; root's `edr-ctl erase 1` logs `DENIED erase 1: no edr:erase (... user_root_t)` |
| Power-Safe evidence disk | `image/snippets/system_files.amber`: `amber-edr-mount`; `src/common/edr_store.c`: `edr_store_commit()` | `df -g /data/edr` shows `sync=mandatory,icheck=enable` |
| Power-cut survival | `host/qemu/plug-pull.sh`, `host/qemu/campaign.sh`; results in `docs/evidence/plug-pull-*` | 110 cuts in 4 campaigns: 0 corrupt (77 full, 33 pre-crash only); boot check PASS after every cut |
| Signed hash chain | `src/common/edr_record.c`: `edr_record_seal()`, `edr_record_check()`; `src/edr-verify/main.c` | `edr-verify` PASS on every record; an altered byte gives `hash mismatch (record altered)` |
| Tamper wall | `decoy-infotainment/main.c` (each attempt tagged with the mechanism); `slog2info -b decoy` | Hardened image: 153 of 153 attempts denied across 11 kinds |

## How we built it

The recorder, resource manager, verifier and attacker are C, built with QNX SDP 8.0 (`qcc`) in an x86_64 Linux container and packed into x86_64 QEMU images with `mkqnximage`. Signing and hashing use Monocypher (BLAKE2b and EdDSA). On the host side there's a test harness that cuts the VM's power mid-crash and scores each run, a plain Node.js dashboard with a three.js 3D crash hall, and an AI reader using a small local model through Ollama. CI runs the tests with warnings as errors on macOS and Linux, plus sanitizers, the static analyzer and a fuzzer on the verifier. Build and run steps: https://github.com/luvudeshi/amber-qnx#build-and-run

## Challenges we ran into

- **Testing power cuts for real.** We built a harness that kills the QEMU VM mid-crash and checks everything after reboot. It caught a real bug: the recorder logged its on-time verdict without an `fsync`, so a cut could lose the newest line (16 of the first 70 runs). Once that was fixed, every later run logged its verdict.
- **Locking down without breaking boot.** Writing a secpol policy that blocks the attacker but not the recorder's own start-up took a lot of iterations, and then a secure-mode policy for the whole platform.
- **Showing real-time behaviour without publishing timings,** which the QNX licence doesn't allow. Counting every tick as on time, late or missed turned out clearer anyway.
- **A record format that can't be cheated.** An earlier format accepted a forged "erased" marker that could unlock a locked crash. The current format signs those flags too.
- **Three people and several AI agents** working on one repo and one shared VM.

## Accomplishments that we're proud of

- 110 power cuts in the middle of a crash, and 0 corrupt records.
- 153 of 153 tamper attempts denied on the hardened image, each tagged with the mechanism that stopped it (secpol, the signed read-only `/system`, pathtrust or file permissions), and even root's login can't erase a crash through `/dev/edr`.
- An investigator write-up where every sentence is tied to the signed record.
- A complete flow you can watch: crash, seal, power cut, verify, explain.

## What we learned

- A power-safe filesystem protects the filesystem, not your record format. Only cutting the power showed whether our write order was right.
- secpol turns isolation into a policy file a reviewer can actually read, and QTD plus pathtrust close the gaps policy alone leaves.
- The details of Part 563 matter. Our first recorder started its clock at the wrong moment, which mixed pre-impact braking into the crash numbers. We switched to the rule's own definition of time zero.

## What's next

- Keep the signing key in a secure element. Today root can still read the private key on disk, even though it can't change `/system` or erase through `/dev/edr`.
- A counter stored outside the evidence disk, so deleting the newest record can't pass for a power cut.
- The Part 563 data elements and format rules we haven't covered yet, and a physical power-cut rig on real aarch64 hardware.

Honest limits: every value comes from a simulated car, the power-cut campaigns ran on the open image (the hardened image passed two live cuts, including the one in the video), and Amber has only run on x86_64 QEMU. Details: `docs/part563-mapping.md` and the README's limitations section.

## Built with

qnx-8.0, qnx-sdp, qcc, mkqnximage, qemu, qnx6, secpol, qtd, pathtrust, resmgr, slm, slogger2, c, monocypher, node.js, javascript, three.js, python, bash, ollama, qwen2.5

## Links

- Repo (Apache-2.0): https://github.com/luvudeshi/amber-qnx
- Demo video: <YouTube URL>
