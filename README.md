# Amber: a crash recorder that survives the crash

Amber is an automotive **event data recorder (EDR)**, the car's "black box", built on **QNX 8.0**.

When a crash happens, Amber freezes 20 seconds of driving data at 10 Hz plus the last 5 seconds at 100 Hz (the 2024 update of US 49 CFR Part 563) and commits that pre-crash record within 100 ms. If power lasts through the 250 ms crash pulse, it commits the full record as a second file on the same hash chain.

- **Power-cut safe:** cut the power at any moment and the record is either complete and verified, or cleanly absent. It is never corrupt.
- **Tamper-evident:** records are hash-chained (BLAKE2b) and signed (EdDSA).
- **Protected:** QNX security policies (secpol) guard the records.
- **AI reconstruction:** a local AI model writes a plain-English account of the crash, and every sentence cites the recorded data it came from.

> Status: in active development for the QNX Global Hackathon (Automotive & Mobility). Remaining scope is in [PLAN.md](PLAN.md).

## Repository layout
| Path | What |
|---|---|
| `src/common/` | Portable core: record format, hash chain, crash trigger, ring buffer, recorder state machine, scenario physics, QNX platform layer |
| `src/vehicle-sim/`, `src/edr-recorder/`, `src/edr-verify/`, `src/edr-mgr/`, `src/decoy-infotainment/` | QNX programs |
| `tests/` | Unit and end-to-end tests (run on the development host) |
| `docker/` | x86_64 Linux build container for macOS hosts, plus one-time QNX SDP 8.0 setup |
| `image/` | QNX target image configuration (mkqnximage snippets, secpol policy) |
| `host/` | Dashboard, investigator tool and AI reader, plug-pull torture test |

## Build
- **QNX version:** QNX SDP 8.0 (QNX Everywhere, non-commercial licence)
- **Target:** QEMU (aarch64le; x86_64 also supported)
- **Toolchain:** `qcc` from SDP 8.0, run in the `docker/` container

```bash
make HOST=1 test          # unit tests on the development host
docker/container.sh       # build and start the QNX build container
docker/build.sh ARCH=aarch64le
```

Full build and run instructions will follow as the image and target pieces land.

## License
Apache-2.0. Vendored Monocypher is BSD-2-Clause / CC0 (`src/common/monocypher/LICENCE.md`).
