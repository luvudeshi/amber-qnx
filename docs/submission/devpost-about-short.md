# Devpost "About the project": medium length, conversational, with images

> Paste everything below the line. Images load from the public repo on GitHub (raw.githubusercontent.com). The long version with the full evidence table is `devpost-about.md`.

---

![Amber](https://raw.githubusercontent.com/luvudeshi/amber-qnx/main/docs/img/key-art-cover.jpg)

**We cut the power in the middle of a crash 110 times and never got a corrupt record. A rogue app on the same CPU core tried to mess with the evidence 153 times, and QNX said no every time.**

## Inspiration

Every modern car has a crash recorder, the "black box" that saves what the car was doing right before an accident. After a crash it's often the only neutral witness, and investigators, courts and insurers all lean on it. The rules around it are getting tougher too: the US is moving to 20 seconds of pre-crash data (phasing in from 2028), and the EU wants that data protected against tampering.

What got us thinking was the awkward part. A crash is exactly the moment a car can lose power, so the recorder has to save everything on time and survive having the power yanked halfway through a write. On top of that, in today's software-defined cars the recorder shares a chip with infotainment and other apps, so you also need to prove nothing else touched the data. Guaranteed scheduling, a power-safe filesystem and security enforced by the OS are exactly what QNX is good at, so building the recorder on QNX 8.0 felt like the obvious fit.

## What it does

Amber is a crash recorder that runs on QNX 8.0 inside a QEMU virtual machine, with a simulated car feeding it data.

While you drive, the car's sensors (speed, acceleration, steering, accelerator, brakes, seatbelt and the airbag warning lamp) stream in 100 times a second. Amber keeps the last 20 seconds in memory and doesn't write a record until something actually happens. Slamming on the brakes isn't a crash, so nothing gets saved.

When the speed changes by 8 km/h within 150 ms (that's the crash trigger the US rule, Part 563, defines), Amber seals the pre-crash record against a 100 ms deadline, then records the impact itself and writes the full record. Every record is signed and chained to the one before it, so if anyone edits one, re-signs it or deletes one from the middle, it shows. Crashes over the airbag threshold get locked so they can't be overwritten.

Then we tried to break it. We killed the whole virtual machine in the middle of a crash 110 times (on the standard image). After every reboot, a boot check verified the evidence, and we got zero corrupt records. Every crash was there, either complete or with its sealed pre-crash part.

We also wrote a deliberately nasty "infotainment" app that runs on the same CPU core as the recorder and keeps attacking it. It tries to read, delete, rewrite and erase records, steal the signing key, fake the car's data, kill the recorder, swap out the recorder's program and run copied code. On our hardened image QNX blocked all 153 attempts. Even root's login can read records through `/dev/edr` but can't erase them.

Finally, there's the investigator's side. When you open a record, the signature and chain get checked first. Then a small AI model, running locally on the investigator's computer, writes up what happened in plain English, and every sentence has to point back to facts in the record. If a sentence isn't backed by the data, a checker strikes it out and shows why. The AI only runs on the host, never in the car's software.

All of it comes together in one dashboard: the live car in a 3D crash hall, the crash replayed in slow motion from the sealed record, the shelf of sealed records, the investigation, the AI write-up, the power-cut results and the tamper wall.

![A frontal crash sealed into amber in the 3D crash hall](https://raw.githubusercontent.com/luvudeshi/amber-qnx/main/docs/img/crash-sealed-shelf.jpg)

## How we used QNX

We leaned on QNX features rather than treating it as just another POSIX system:

- **Message passing.** The recorder sleeps on a private channel and gets woken by a QNX timer pulse every tick (`src/common/platform.c`). The records are only served through our own resource manager, `/dev/edr` (`src/edr-mgr/main.c`). QNX tags every message with the caller's security type, so a client can't pretend to be someone else.
- **Security policy (secpol).** Every program gets its own type, and we added our own policy class, `edr { read export erase }`, which `/dev/edr` checks on every request (`image/policy/amber.pol`). On the hardened image the recorder drops its start-up privileges once it's running, and secpol runs in secure mode. No Amber program gets the ability to signal another, and each one runs as its own user.
- **QNX Trusted Disk and pathtrust.** On the hardened image, `/system`, holding all our programs plus the public key the records are checked against, is signed at build time and mounted read-only. Pathtrust stops code copied to `/data` from running at all.
- **Real-time scheduling.** The recorder runs at `SCHED_FIFO` priority 63 with its memory locked. We pinned it to the same core as the attacker's CPU-burning thread on purpose, so it's really the scheduler protecting it, not a spare core.
- **Power-Safe filesystem.** Records live on their own `qnx6` disk mounted with `sync=mandatory`, written as a temp file, then `fsync`, rename and a directory `fsync`.
- **SLM and slogger2.** SLM starts each piece with its own user, security type and CPU mask, waits for the evidence disk and the boot check, and restarts anything that dies. slogger2 keeps the logs the tamper wall is built from.

![Every tamper attempt denied, each tagged with the QNX mechanism that stopped it](https://raw.githubusercontent.com/luvudeshi/amber-qnx/main/docs/img/tamper-wall.jpg)

## How we built it

The recorder, resource manager, verifier and attacker app are written in C and built with QNX SDP 8.0 (`qcc`) inside a Linux container. We pack them into QEMU x86_64 images with `mkqnximage`: an open image and a hardened one. Signing and hashing use Monocypher. On the host side there's a Node.js dashboard with a three.js 3D crash hall, a harness that cuts the VM's power mid-crash and scores each run, and the AI reader using Ollama with qwen2.5:3b. CI runs the tests on macOS and Linux with sanitizers and a fuzzer.

![The AI reconstruction: every sentence cites the record, and unsupported sentences get struck out](https://raw.githubusercontent.com/luvudeshi/amber-qnx/main/docs/img/ai-reconstruction.jpg)

## Challenges we ran into

- **Testing power cuts for real.** Our harness kills the VM mid-crash and checks everything after the reboot. It actually caught a bug for us: the recorder was writing its "sealed on time" log line without an `fsync`, so a badly timed cut could lose it. Once we fixed that, every run logged its verdict.
- **Locking things down without breaking boot.** Getting a security policy that blocks the attacker but still lets the recorder start up took a lot of back and forth, and then we had to do it again for secure mode.
- **Showing real-time behaviour without publishing timings,** which the QNX licence doesn't allow. So we counted every tick as on time, late or missed instead. At priority 63 the recorder caught 10 out of 10 test crashes; when we moved it below the attacker's load, it caught 0 out of 10.
- **Making the record format cheat-proof.** An earlier version let a forged "erased" marker unlock a locked crash. We fixed it by signing those flags too.

## Accomplishments that we're proud of

- 110 power cuts in the middle of a crash, 0 corrupt records.
- 153 out of 153 tamper attempts blocked on the hardened image, each tagged with the mechanism that stopped it.
- An AI write-up where every sentence is tied back to the signed record.
- A full flow you can actually watch: crash, seal, power cut, verify, explain.

## What we learned

A power-safe filesystem keeps the filesystem safe, but not necessarily your own file format. We only found out whether our write order was right by actually cutting the power. We also really liked how secpol turns isolation into a policy file someone can sit down and read.

## What's next

We'd like to move the signing key into a secure element (right now root can still read it off the disk), add the Part 563 data elements we haven't covered yet, and try it on real aarch64 hardware with a physical power-cut rig. Everything today runs on x86_64 QEMU with a simulated car.

Repo: https://github.com/luvudeshi/amber-qnx
