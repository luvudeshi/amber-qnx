# Part 563 data elements in Amber

US 49 CFR Part 563 sets out what an event data recorder in a light vehicle must record when it records anything, and how. The December 2024 amendment lengthens the pre-crash window of the timed elements (speed, accelerator, brake and the others) to 20 s and raises their sample rate to 10 Hz.

This page maps each element to where Amber keeps it, and says plainly what is missing or simplified. Every value comes from the simulated car ([`src/common/scenario.c`](../src/common/scenario.c)). From standstill, or after a crash, starting a scenario sets the car's speed at once (from 0 straight to 90 km/h for the frontal crash, like a run-up on a test track), so a record whose 20 s window reaches back before that start shows a step in speed that no real car could make. A car that is already moving keeps its speed and eases to the new one (highway, then frontal, goes smoothly from 100 to 90 km/h). An impact is a half-sine pulse; after it the car rebounds slightly (about 3% of the impact delta-V), coasts, and from 0.5 s after the pulse slows at 0.5 g. What Amber does for real is record those signals, seal them and keep them safe.

The record layout is [`edr_record_t`](../src/common/edr_record.h) (fixed size, 19,916 bytes). Each sample is an [`edr_sample_t`](../src/common/edr_types.h) of 28 bytes. A record holds two pre-crash windows:

- `pre[]`: the last 5 s at 100 Hz (500 samples), Amber's own addition at the full bus rate,
- `pre10[]`: the last 20 s at 10 Hz (200 samples), the 2024 window.

Both windows end exactly at time zero. The recorder keeps the last 20.3 s of samples at 100 Hz (about 57 KB, locked in memory with the rest of the recorder), and at the trigger it copies the windows that end at time zero, which is a few samples before the trigger: `pre[]` holds -4.99 s to 0 s at 100 Hz, and `pre10[]` holds every tenth sample from -19.9 s to 0 s (200 samples, so the -20.0 s end point of the Part 563 interval is the one point not kept). The `t_ms` of the last sample of both windows equals `time_zero_ms`. The frontal airbag warning lamp element at -1.0 s is the sample 100 places before the end of `pre[]`.

Records made before commit c257e1b used a simpler rule: time zero was the first sample of the 150 ms trigger window, and both windows ended at the trigger, up to 0.15 s after it. The first three published plug-pull campaigns (90 cuts, [docs/evidence](evidence/)) ran on that earlier recorder: the first two at commits 899f768 and e93624b (recorder code as of f15a8b6), the synced-log campaign at 62859f0 (recorder code as of 9485292). Their records keep the old time zero, and their maximum delta-V includes the pre-impact braking in that window. The fourth, [plug-pull-20-v3](evidence/plug-pull-20-v3/) (20 cuts), ran on the current recorder and record format 3.

Both windows store every field of the sample. `edr-verify -j` prints all fields of `pre` but only `t_ms`, `speed_kmh` and `brake_on` of `pre10`; the binary record has the rest.

Legend: **Recorded** means the element is in the sealed record. **Partial** means it is recorded with a stated difference. **Not recorded** means Amber does not have it.

## Event definition and handling

| Part 563 rule | Amber | Where |
|---|---|---|
| Trigger: a change in longitudinal velocity of 8 km/h or more within 150 ms | Same threshold and window, on the sum of the last 15 per-sample delta-V increments | [`crash_detect.c`](../src/common/crash_detect.c), `EDR_TRIGGER_DV_KMH`, `EDR_TRIGGER_WINDOW_MS` in [`edr_types.h`](../src/common/edr_types.h) |
| Time zero (continuously running algorithm): the first point in the interval where a longitudinal cumulative delta-V of over 0.8 km/h is reached within 20 ms | Same rule, tracked on every sample: when the delta-V of the last two samples (20 ms) first exceeds 0.8 km/h, time zero is the start of that 20 ms interval. Braking at 0.9 g is about 0.64 km/h per 20 ms, so it does not set time zero; a crash pulse sets it at its onset. If an event began before the 150 ms trigger window (braking harder than about 1.13 g into an impact), time zero is the first such interval inside the window, so it is never more than 16 samples before the trigger | `crash_detect_feed()`, `crash_detect_window()` in [`crash_detect.c`](../src/common/crash_detect.c); `time_zero_ms` |
| End of event: the moment the cumulative delta-V within 20 ms becomes 0.8 km/h or less | Same rule, from the third point after time zero. It sets the end of the maximum delta-V window and when phase 2 can be sealed. Not stored as its own field | `find_end_of_event()` in [`recorder.c`](../src/common/recorder.c) |
| Data from an event with a frontal air bag deployment is locked and may not be overwritten | Any event whose largest delta-V reaches 25 km/h (the simulated deployment threshold) is flagged `AIRBAG` and `LOCKED`. A locked event can never be erased, and the store never overwrites any committed file, locked or not. | `finalize()` in [`recorder.c`](../src/common/recorder.c), `EDR_AIRBAG_DV_KMH`; `edr_store_commit()` and `edr_store_tombstone()` in [`edr_store.c`](../src/common/edr_store.c) |
| Non-deployment events may be overwritten by later events | Amber never overwrites. Each event gets the next sequence number. An unlocked event can be replaced by a tombstone only through edr-mgr in maintenance mode. | [security.md](security.md) |
| Data must survive the crash | Two-phase commit with fsync and atomic rename on the Power-Safe filesystem | [power-safety.md](power-safety.md) |

## Table I: required elements

| Element | Part 563 window and rate | Amber | Status |
|---|---|---|---|
| Delta-V, longitudinal | 0 to 250 ms, every 10 ms | `dv_kmh[26]`, cumulative delta-V at 0, 10, ... 250 ms after time zero, integrated from `accel_long_g`; `dv_kmh[0]` is 0. Phase 1 holds the points from time zero to the trigger (3 to 17; 4 for the frontal scenario); phase 2 holds all 26. `n_dv` says how many are valid. | Recorded |
| Maximum delta-V, longitudinal | 0 to 300 ms or 0 to end of event plus 30 ms, whichever is shorter | `max_dv_kmh` (signed), over that window. The recorder keeps delta-V out to 300 ms internally for this, so phase 2 is sealed at 250 ms, or up to 300 ms when the event lasts longer than 220 ms | Recorded |
| Time, maximum delta-V | Same window | `max_dv_time_ms`, ms after time zero. It can be later than 250 ms, past the last stored point, for an event that lasts that long | Recorded |
| Speed, vehicle indicated | -20 to 0 s, 10 Hz | `pre10[].speed_kmh`, -19.9 s to 0 s (see above); also `pre[].speed_kmh` at 100 Hz for the last 5 s | Recorded |
| Engine throttle or accelerator pedal, % full | -20 to 0 s, 10 Hz | `throttle_pct` in every sample of `pre10[]` and `pre[]` | Recorded |
| Service brake, on/off | -20 to 0 s, 10 Hz | `brake_on` in every sample | Recorded |
| Ignition cycle, crash | At -1.0 s | `ignition_cycle` in the header. Counted once per boot (`/data/edr/ignition`), not per recorder restart. | Recorded |
| Ignition cycle, download | At download | Not stored. A reader could add it at download time; none does. | Not recorded |
| Safety belt status, driver | At -1.0 s | `belt_driver` in every sample (fixed per scenario: unbuckled in `rear-end`) | Recorded |
| Frontal air bag warning lamp, on/off | At -1.0 s | `airbag_lamp` in every sample; the value at -1.0 s is `pre[n_pre - 101]`. The simulator sets it per scenario: on in `rear-end` (a simulated airbag fault), off in the others | Recorded |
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
| Steering input | `steering_deg` (+ = left, steering-wheel degrees) in every sample. In the simulator the lateral acceleration follows from it through a kinematic bicycle model (wheelbase 2.7 m, steering ratio 15:1, tyre friction circle mu 1.0 shared with braking, 0.12 s lag): highway lane changes, a left-right swerve under ABS in hard-brake, a late evasive steer in frontal. The yaw rate (lateral acceleration / speed) goes to the dashboard telemetry only, not to the record | Recorded |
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
| `time_zero_ms` | Simulation time of time zero; every sample has its own `t_ms`, and the last sample of `pre[]` and of `pre10[]` is at time zero |
| `prev_hash` | Hash of the previous file in the chain |
| `signer_pub` | The recorder's public key |
| `hash` | BLAKE2b-256 of everything before it |
| `sig` | EdDSA signature over `hash` |

## Trigger conformance

[`tests/test_trigger_matrix.c`](../tests/test_trigger_matrix.c) feeds synthetic pulses and the scripted scenarios, sample by sample, through the real recorder code (`recorder_feed` and `recorder_commit`) and prints this table as part of `make HOST=1 test`. For every triggered synthetic pulse it also checks that time zero is at the pulse onset, that both pre-crash windows end there, and that the maximum delta-V is within 10% of the pulse. The 25 km/h lock threshold is tested just above and below it (25.1 and 24 km/h).

| Case | Expected | Result | Verdict |
|---|---|---|---|
| 8.5 km/h in 150 ms (constant) | triggers, not locked | triggers, not locked | pass |
| Rear impact, +15 km/h in 100 ms | triggers, not locked | triggers, not locked | pass |
| Frontal, 24 km/h in 100 ms | triggers, not locked | triggers, not locked | pass |
| Frontal, 25.1 km/h in 100 ms | triggers, locked | triggers, locked | pass |
| 7.5 km/h in 150 ms (constant) | no trigger | no trigger | pass |
| 10 km/h spread over 400 ms | no trigger | no trigger | pass |
| Curb strike, 10 g for 20 ms | no trigger | no trigger | pass |
| 1.0 g braking for 3 s | no trigger | no trigger | pass |
| Scenario frontal (38 km/h) | triggers, locked | triggers, locked | pass |
| Scenario rear-end (17 km/h) | triggers, not locked | triggers, not locked | pass |
| Scenario hard-brake (0.85 g) | no trigger | no trigger | pass |
| Scenario pothole (4 g jolt) | no trigger | no trigger | pass |
| Scenario highway | no trigger | no trigger | pass |

The scripted frontal crash (a 38 km/h half-sine over 110 ms) records a maximum delta-V of about 38 km/h at about 110 ms after time zero, checked in [`tests/test_pipeline.c`](../tests/test_pipeline.c), together with a delta-V below 0.5 km/h at every point before the pulse begins.

## Not covered

- Part 563's data format rules (ranges, accuracy and resolution for each element) are not checked.
- There is no standard download tool. The readouts are `edr-verify -j`, `/dev/edr/<seq>` and the AI reader.
- Part 563 itself does not require a hash chain, signatures or access control. Those are Amber's additions for evidence integrity.
