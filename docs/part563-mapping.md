# Part 563 data elements in Amber

US 49 CFR Part 563 sets out what an event data recorder in a light vehicle must record when it records anything, and how. The December 2024 amendment lengthens the pre-crash window of the timed elements (speed, accelerator, brake and the others) to 20 s and raises their sample rate to 10 Hz.

This page maps each element to where Amber keeps it, and says plainly what is missing or simplified. Every value comes from the simulated car ([`src/common/scenario.c`](../src/common/scenario.c)). From standstill, or after a crash, starting a scenario sets the car's speed at once (from 0 straight to 90 km/h for the frontal crash, like a run-up on a test track), so a record whose 20 s window reaches back before that start shows a step in speed that no real car could make. A car that is already moving keeps its speed and eases to the new one (highway, then frontal, goes smoothly from 100 to 90 km/h). What Amber does for real is record those signals, seal them and keep them safe.

The record layout is [`edr_record_t`](../src/common/edr_record.h) (fixed size, 19,916 bytes). Each sample is an [`edr_sample_t`](../src/common/edr_types.h) of 28 bytes. A record holds two pre-crash windows:

- `pre[]`: the last 5 s at 100 Hz (500 samples), Amber's own addition at the full bus rate,
- `pre10[]`: the last 20 s at 10 Hz (200 samples), the 2024 window.

Both windows are copied at the trigger, which comes up to 150 ms after time zero (time zero is the first sample of the 150 ms trigger window). So they end up to 0.15 s after time zero and start the same amount short of -20 s and -5 s: for a frontal crash, `pre10[]` covers about -19.8 s to +0.14 s and `pre[]` about -4.85 s to +0.14 s. The oldest samples of the Part 563 window are not held. That is why the timed elements below are marked Partial.

Both windows store every field of the sample. `edr-verify -j` prints all fields of `pre` but only `t_ms`, `speed_kmh` and `brake_on` of `pre10`; the binary record has the rest.

Legend: **Recorded** means the element is in the sealed record. **Partial** means it is recorded with a stated difference. **Not recorded** means Amber does not have it.

## Event definition and handling

| Part 563 rule | Amber | Where |
|---|---|---|
| Trigger: a change in longitudinal velocity of 8 km/h or more within 150 ms | Same threshold and window, on the sum of the last 15 per-sample delta-V increments | [`crash_detect.c`](../src/common/crash_detect.c), `EDR_TRIGGER_DV_KMH`, `EDR_TRIGGER_WINDOW_MS` in [`edr_types.h`](../src/common/edr_types.h) |
| Time zero | Simplified: the first sample of the 150 ms window that crossed the trigger. Part 563 defines time zero with its own smaller wake-up criterion. | `crash_detect_window()`, `time_zero_ms` |
| Data from an event with a frontal air bag deployment is locked and may not be overwritten | Any event whose largest delta-V reaches 25 km/h (the simulated deployment threshold) is flagged `AIRBAG` and `LOCKED`. A locked event can never be erased, and the store never overwrites any committed file, locked or not. | `finalize()` in [`recorder.c`](../src/common/recorder.c), `EDR_AIRBAG_DV_KMH`; `edr_store_commit()` and `edr_store_tombstone()` in [`edr_store.c`](../src/common/edr_store.c) |
| Non-deployment events may be overwritten by later events | Amber never overwrites. Each event gets the next sequence number. An unlocked event can be replaced by a tombstone only through edr-mgr in maintenance mode. | [security.md](security.md) |
| Data must survive the crash | Two-phase commit with fsync and atomic rename on the Power-Safe filesystem | [power-safety.md](power-safety.md) |

## Table I: required elements

| Element | Part 563 window and rate | Amber | Status |
|---|---|---|---|
| Delta-V, longitudinal | 0 to 250 ms, every 10 ms | `dv_kmh[26]`, cumulative delta-V at 0, 10, ... 250 ms after time zero, integrated from `accel_long_g`. Phase 1 holds the points known at the trigger (up to 15); phase 2 holds all 26. `n_dv` says how many are valid. | Recorded |
| Maximum delta-V, longitudinal | 0 to 300 ms | `max_dv_kmh` (signed), but over the 0 to 250 ms points only | Partial |
| Time, maximum delta-V | 0 to 300 ms | `max_dv_time_ms`, over 0 to 250 ms | Partial |
| Speed, vehicle indicated | -20 to 0 s, 10 Hz | `pre10[].speed_kmh`; also `pre[].speed_kmh` at 100 Hz for the last 5 s. The window ends at the trigger (see below) | Partial |
| Engine throttle or accelerator pedal, % full | -20 to 0 s, 10 Hz | `throttle_pct` in every sample of `pre10[]` and `pre[]`. The window ends at the trigger | Partial |
| Service brake, on/off | -20 to 0 s, 10 Hz | `brake_on` in every sample. The window ends at the trigger | Partial |
| Ignition cycle, crash | At -1.0 s | `ignition_cycle` in the header. Counted once per boot (`/data/edr/ignition`), not per recorder restart. | Recorded |
| Ignition cycle, download | At download | Not stored. A reader could add it at download time; none does. | Not recorded |
| Safety belt status, driver | At -1.0 s | `belt_driver` in every sample (fixed per scenario: unbuckled in `rear-end`) | Recorded |
| Frontal air bag warning lamp, on/off | At -1.0 s | `airbag_lamp` in every sample, but the simulator always writes 0 and `edr-verify -j` does not print it | Partial |
| Frontal air bag deployment, time to deploy (driver, right front passenger) | Event | Not stored. Only the `AIRBAG` flag says the simulated threshold was reached. | Not recorded |
| Multi-event, number of event | Event | Not stored. Each event is its own pair of files with its own sequence number. | Not recorded |
| Time from event 1 to 2 | As needed | Not stored | Not recorded |
| Complete file recorded (yes/no) | Event | Closest equivalent: the `FULL` flag and the presence of `event_N_full.edr`. A phase-1-only event is a complete phase-1 file, not a complete event. | Partial |

## Table II: elements recorded when the vehicle has them

| Element | Amber | Status |
|---|---|---|
| Lateral acceleration | `accel_lat_g`, pre-crash only (in `pre[]` and `pre10[]`). Part 563 asks for it during the crash pulse. | Partial |
| Longitudinal acceleration | `accel_long_g`, pre-crash only. During the pulse only the delta-V derived from it is kept. | Partial |
| ABS activity | `abs_active` in every sample (the simulator sets it while braking at 0.8 g or more above 15 km/h) | Recorded |
| Steering input | `steering_deg` (+ = left) in every sample | Recorded |
| Stability control | Not modelled | Not recorded |
| Engine RPM | Not modelled | Not recorded |
| Normal acceleration, vehicle roll angle | Not modelled | Not recorded |
| Lateral delta-V and its maximum, resultant delta-V | Not modelled | Not recorded |
| Right front passenger belt, seat positions, occupant size, suppression switch | Not modelled | Not recorded |
| Pretensioner, side and curtain air bag deployment, multi-stage disposal | Not modelled | Not recorded |

## Record metadata Amber adds

| Field | Purpose |
|---|---|
| `seq` | Sequence number, 1, 2, 3 ... with no gaps; a missing number is detected as a deleted event |
| `event_type` | Always 1 (longitudinal) |
| `flags` | `LOCKED`, `AIRBAG`, `PRE` (phase 1), `FULL` (phase 2) |
| `time_zero_ms` | Simulation time of time zero; every sample has its own `t_ms` |
| `prev_hash` | Hash of the previous file in the chain |
| `signer_pub` | The recorder's public key |
| `hash` | BLAKE2b-256 of everything before it |
| `sig` | EdDSA signature over `hash` |

## Not covered

- Part 563's data format rules (ranges, accuracy and resolution for each element) are not checked.
- There is no standard download tool. The readouts are `edr-verify -j`, `/dev/edr/<seq>` and the AI reader.
- Part 563 itself does not require a hash chain, signatures or access control. Those are Amber's additions for evidence integrity.
