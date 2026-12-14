# Amber — remaining scope

> Historical: this is the team's plan from before the work, kept for the record. The current design and results are in [README.md](README.md) and [docs/](docs/). The phase-1 deadline is 100 ms everywhere.

Amber already records a frontal crash on QNX 8.0: `SCHED_FIFO`, a 10 ms pulse loop, a BLAKE2b + Ed25519 chain, and an atomic `.tmp` → `fsync` → `rename` → directory `fsync` commit. A frontal crash on the QEMU image commits within the 100 ms phase-1 deadline, and the dashboard reads that record off the target.

The recorder now freezes `event_N_pre.edr` at the trigger and `event_N_full.edr` after the 250 ms pulse. The scorecard asks `edr-verify` before it will call a file intact. `host/qemu/run.sh` already uses `cache=directsync`, but the guest disk is the `mkqnximage` vmdk and `/data` is mounted `sync=optional`. A plug-pull on that disk does not prove `fs-qnx6`.

Keep the name Amber. Keep the hash chain, the pulse loop, the seqlock vehicle bus, and the atomic store. Do not switch the chain to SHA-256.

## Build

1. **Two-phase commit.** On the Δv trigger, freeze the ring and `fsync` `event_N_pre.edr` within 100 ms, measured with `CLOCK_MONOTONIC` from the trigger. If power lasts through the 250 ms pulse, `fsync` `event_N_full.edr` on the same chain. Pre-crash data becomes 20 s at 10 Hz plus the last 5 s at 100 Hz (2024 Part 563). `edr-verify` may report only three outcomes: cleanly absent, Phase-1 intact, or full intact. A torn `.edr` or a broken chain is a failure. Host tests stay green (`make HOST=1 test`).

2. **Honest plug-pull.** Put `/data/edr` on a second **raw** disk: `mkqnx6fs -o+icheck`, mounted `sync=mandatory,icheck=enable`. QEMU flags `format=raw,cache=directsync` (on macOS, `aio=threads`). Not qcow2, not vmdk, not `sync=optional`. The torture harness watches the serial console, waits a random 0–400 ms after `CRASH_START`, and `kill -9`s QEMU. Scorecard: zero corrupt files, the Phase-1 deadline rate, and the split of absent / pre-only / full. Prove 20 runs, then 50. Go to 200 only if a boot is fast enough.

3. **secpol, one picture.** `/data/edr` owned `edr:edr` (`0750`): a decoy `rm` returns `EACCES`. `/dev/edr` attached with `secpol_resmgr_attach()`: a decoy `open` and a `kill` of `edr-recorder` return `EPERM`. Pin the recorder and the decoy hog to CPU 0. The hog must not increase `samples_overrun`.

4. **AI after the scorecard is green.** If `edr-verify` fails, do not call the model. If it passes, every number in the model text must match the binary record, or the tool falls back to a fixed summary.

## Work split

- **Two-phase commit and the plug-pull scorecard.** Portable recorder, host tests, serial harness.
- **secpol, the boot image (including the raw disk), and the AI reader.** `edr-mgr`, policy, image snippets, host-side reader.

## Out of scope

Demo video, codelab, Devpost text, HAM restart, eCall, an SSH torture loop, a dashboard rewrite.

## Order

1. Two-phase commit and host tests.
2. Raw `sync=mandatory` disk and one manual `SIGKILL`.
3. Serial harness and the 20-run scorecard.
4. secpol denials and the same-core hog.
5. Numeric AI gate.
6. Point the existing dashboard at Phase-1 / Phase-2 and the scorecard. Do not redesign it.
