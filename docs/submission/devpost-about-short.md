# Devpost "About the project": short, with images

> Paste everything below the line. Images load from the public repo on GitHub (raw.githubusercontent.com). The long version with the evidence table is `devpost-about.md`; the evidence is also in the "main technology requirement" answer (`devpost-tech.md`).

---

![Amber](https://raw.githubusercontent.com/luvudeshi/amber-qnx/main/docs/img/key-art-cover.jpg)

**110 power cuts in the middle of a crash, 0 corrupt records. 153 of 153 attacks from a rogue app on the same CPU core, denied.**

## Inspiration

After a crash, the car's event data recorder (its "black box") is often the only neutral witness. Investigators, courts and insurers rely on it, and the rules are getting stricter: the US now requires 20 seconds of pre-crash data (phased in from 2028), and the EU requires the data to be protected against tampering. But a crash is exactly when the car can lose power, and in a software-defined vehicle the recorder shares a chip with infotainment apps. QNX's guaranteed scheduling, power-safe filesystem and OS-enforced security are built for this, so we built the recorder on QNX 8.0.

## What it does

Amber is a crash recorder running on QNX 8.0 in a QEMU virtual machine, fed by a simulated car.

- **Watches the car.** Speed, acceleration, steering, accelerator, brakes, seatbelt and the airbag lamp stream in 100 times a second. Amber keeps the last 20 seconds in memory and writes no record until there's a real crash.
- **Seals the crash.** When the speed changes by 8 km/h within 150 ms (Part 563's trigger), Amber seals the pre-crash record against a 100 ms deadline, then writes the full record. Every record is signed and chained, and airbag-level crashes are locked.
- **Survives the power cut.** We killed the VM mid-crash 110 times (on the open image). After every reboot the boot check verified the evidence: 0 corrupt records.
- **Shuts out other software.** A hostile "infotainment" app on the same core tries to read, delete, rewrite and erase records, steal the key, kill the recorder and run copied code. On the hardened image QNX denied all 153 attempts. Even root's login can't erase a record.
- **Explains the crash.** After the signature check, a small local AI model writes what happened, and every sentence must cite the record. A checker strikes out anything the data doesn't back up.

![A frontal crash sealed into amber in the 3D crash hall](https://raw.githubusercontent.com/luvudeshi/amber-qnx/main/docs/img/crash-sealed-shelf.jpg)

![Every tamper attempt denied, each tagged with the QNX mechanism that stopped it](https://raw.githubusercontent.com/luvudeshi/amber-qnx/main/docs/img/tamper-wall.jpg)

![The AI reconstruction: every sentence cites the record, unsupported sentences are struck out](https://raw.githubusercontent.com/luvudeshi/amber-qnx/main/docs/img/ai-reconstruction.jpg)

## How we built it

C on QNX SDP 8.0 (`qcc`), packed into QEMU x86_64 images with `mkqnximage`. It uses QNX timer pulses and message passing, our own resource manager (`/dev/edr`), secpol with a custom `edr { read export erase }` class, QNX Trusted Disk and pathtrust on the hardened image, `SCHED_FIFO` priority 63, the Power-Safe `qnx6` filesystem, and SLM. Monocypher handles signing. The host side is a Node.js dashboard with a three.js 3D crash hall, a power-cut test harness, and an AI reader using Ollama with qwen2.5:3b.

![Architecture](https://raw.githubusercontent.com/luvudeshi/amber-qnx/main/docs/img/architecture.png)

## Challenges we ran into

- The power-cut harness caught a real bug: a verdict log line written without `fsync` could be lost in a cut. Once that was fixed, every later run logged its verdict.
- Writing a secpol policy that blocks the attacker without breaking the recorder's own start-up.
- Proving real-time behaviour without publishing timings (the QNX licence forbids it). We counted every tick as on time, late or missed instead: at priority 63 the recorder caught 10 of 10 crashes; moved below the attacker, 0 of 10.

## Accomplishments that we're proud of

- 110 power cuts, 0 corrupt records.
- 153 of 153 tamper attempts denied on the hardened image.
- A complete flow you can watch: crash, seal, power cut, verify, explain.

## What we learned

A power-safe filesystem protects the filesystem, not your record format: only cutting the power showed whether our write order was right. And secpol turns isolation into a policy file a reviewer can actually read.

## What's next

Keep the signing key in a secure element, add the remaining Part 563 data elements, and test on real aarch64 hardware with a physical power-cut rig. Today every value comes from a simulated car, on x86_64 QEMU.

Repo: https://github.com/luvudeshi/amber-qnx
