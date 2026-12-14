# Real-time control: per-tick deadline accounting, at FIFO 63 and below the hog

The recorder's 10 ms loop now accounts for every tick ([`plat_ticker_wait()`](../../../src/common/platform.c)). Tick *k* is due at the start of the schedule plus *k* periods, and each tick ends up in exactly one of three counts:

| Count | Meaning |
|---|---|
| on time | serviced less than one period after it was due |
| `ticks_late` | serviced more than one period after it was due **although the recorder was already waiting for it**: it was ready and did not get the CPU (preempted or starved) |
| `ticks_missed` | became a period overdue while the recorder was **still busy with its own work** (committing a record: the phase-1 `fsync` runs inside the loop by design). The next wake services it, and the vehicle-bus ring keeps its samples |

`ticks_total` = on time + `ticks_late` + `ticks_missed`. The counts are on the vehicle bus (`rec_status_t`), in the telemetry JSON (`rec.ticks_total`, `rec.ticks_late`, `rec.ticks_missed`) and in the recorder's private `commit.log`. Before this, the only timeliness counter was `samples_overrun`, which moves only once the recorder is more than about 2.5 s behind (the 256-sample bus ring minus a margin of 8), so it said nothing about single ticks.

`ticks_late` is the scheduler question: when the recorder is ready to run, does it get the CPU within one period? `ticks_missed` is the recorder's own work, which priority cannot shorten.

## Results

Ten scenarios per run with the host awake (frontal and rear-end, alternating), CPU 0 fully loaded at priority 10 during each:

| | Run A: recorder at FIFO 63 (default) | Run B: recorder at FIFO 5, below the hog |
|---|---|---|
| Crashes recorded | **10 of 10** | **0 of 10** |
| Phase-1 verdicts | 10 on time, 0 late | none (no crash was detected) |
| Failed commits | 0 | 0 |
| `samples_overrun` | 0 | 13424 |
| `ticks_total` | 17795 | 19116 |
| `ticks_late` | **8** | **16003** |
| `ticks_missed` | 19 | 1539 |
| vehicle-sim `ticks_late` (control) | 14 | 39 |

- **Run A.** Every crash was recorded with its phase-1 verdict on time, and no sample was lost. 8 of the 10 scenarios had 0 late ticks. The other 2 had 5 and 3 late ticks, and in the same windows vehicle-sim, which runs above the hog and is not pinned to CPU 0, counted 6 and 5. That points to a pause of the whole virtual machine (the QEMU emulator, on a laptop that was going in and out of sleep during these runs, see below) rather than to the scheduler, but the counters alone cannot prove which. So the strict result for run A is 8 late ticks out of 17795, all in scenarios where the control was late too. The 19 missed ticks are most likely the recorder's own commits, about two per crash (inferred from that count, not measured: a missed tick is any tick that was overdue when the loop came back to wait, so preemption while it processed samples would count too): the phase-1 and phase-2 records are written and synced inside the loop by design, and the shared-memory ring covers the catch-up.
- **Run B, the negative control.** The same load with the recorder below it: the recorder got no CPU while the second burner ran. Every crash in that window was lost (the ring holds about 2.5 s, so the samples were gone by the time the recorder ran again: `samples_overrun` 13424), and it counted 16003 late ticks. vehicle-sim, above the hog, stayed close to on time in the same windows (39 late in total).
- **No late phase-1 verdict in run B**, and that is expected: the phase-1 deadline clock starts when the recorder detects the crash, and a starved recorder never saw these crashes. The verdict cannot show starvation before detection; the tick counters can. This is why the counters were added.
- **Late or missed depends on where the starvation caught the loop.** In one run B scenario (row 12) the recorder was preempted while it was still working through a tick, not while waiting, so most of that stall counted as missed (1539) and 180 as late. `ticks_late + ticks_missed` is the number of ticks serviced over a period late, whatever the cause.

These replace the earlier inference from `samples_overrun` ("it never fell behind"): that counter moves only after about 2.5 s, while `ticks_late` counts each 10 ms tick. The earlier control in [docs/security.md](../../security.md) (a FIFO 70 busy loop raising `samples_overrun` from 0 to 358) still stands.

The binaries were built from commit 9dd9344 (the recorder) and 83bf0d7 (vehicle-sim, which adds the `sim.ticks_*` control). The image itself was not rebuilt.

## Setup

Both runs used the same image (`build/vm`, `SECPOL=open`, the boot-time decoy with its 50% burner at RR 10 on CPU 0) and the same protocol, with the recorder and vehicle-sim from this change started by hand in place of the SLM ones:

- The SLM recorder and vehicle-sim stopped (`slmctl "stop amber-recorder"`, `slmctl "stop amber-vehicle-sim"`); the decoy and `edr-mgr` kept running.
- vehicle-sim as SLM starts it: `on -u 62:64 -T sim_t /bin/sh -c "umask 007; exec vehicle-sim -p 5555"`.
- The recorder as SLM starts it (user, groups, secpol type, CPU 0): `on -u 60:60,64 -C 0 -T edr_t edr-recorder -d /data/edr -P <prio>`, with `-P 63` (the default) for run A and `-P 5` for run B. `-P` sets the loop's FIFO priority and the timer pulse's priority, so the whole loop moves below the burners.
- For each scenario, [`run_rows.py`](run_rows.py) starts a second decoy burning 100% of CPU 0 at RR 10 (`decoy-infotainment -b 100 -C 0`, as user 63 in `infot_t`), so CPU 0 is fully loaded at priority 10, sends `frontal` or `rear-end` (alternating), stops the second burner 12 s later and reads the counters 3 s after that. Each row is the change in the counters over that window.
- vehicle-sim's own 100 Hz loop is accounted the same way and reported as `sim.ticks_*`. It runs at FIFO 20 and is not pinned, so it is a rough witness for the machine as a whole: it can also be delayed by higher-priority system threads on the other CPU (the network stack serving the ssh commands of the protocol).

### Host sleep

The QEMU VM runs on a laptop. When the host sleeps, the whole VM freezes, and on wake its clock has moved on: every tick of the sleep is overdue at once, for the recorder and vehicle-sim alike. These runs were made while the laptop's lid was closed and it slept for most of each quarter of an hour, so [`run_rows.py`](run_rows.py) compares the host's wall clock with its monotonic clock around each scenario, marks a scenario during which the host slept (`host_slept=yes`) and repeats it. Those rows are kept in the CSV (13 in run A, 6 in run B) and left out of the totals above. In run A's, the recorder counted 374088 late ticks and vehicle-sim 374095: a host sleep looks the same to both. An earlier attempt at run A with the burner left on for the whole run was lost to the same effect and is not published. One more caveat: when a host sleep cut an ssh command short, a second burner could be left running into the next scenarios, so some run A scenarios had more load on CPU 0, not less.

## Files

| File | What |
|---|---|
| `rows.csv` | One row per scenario: run, scenario, whether the host slept, whether an event was recorded, phase-1 on-time and late verdicts, failed commits, `samples_overrun`, the recorder's `ticks_total`, `ticks_late`, `ticks_missed`, and vehicle-sim's |
| `summary.txt` | The totals per run, all rows and host-awake rows |
| `run_rows.py` | The protocol (needs the VM booted and the recorder started by hand as above) |
| `summarize.py` | Makes `rows.csv` and the totals from the driver's local output |

Counts and verdicts only: no durations are published (licence 4.6(i)).

## Run it again

```
host/qemu/target.sh ssh 'slmctl "stop amber-recorder"; slmctl "stop amber-vehicle-sim"'
# copy build/x86_64/edr-recorder and vehicle-sim to /tmp/rt/ on the target, then:
host/qemu/target.sh ssh 'on -u 62:64 -T sim_t /bin/sh -c "umask 007; exec /tmp/rt/vehicle-sim -p 5555" </dev/null >/tmp/rt/vsim.log 2>&1 &'
host/qemu/target.sh ssh 'on -u 60:60,64 -C 0 -T edr_t /tmp/rt/edr-recorder -d /data/edr -P 63 </dev/null >/tmp/rt/rec.log 2>&1 &'
python3 docs/evidence/rt-control/run_rows.py A 12 80 build/rt-control/runA.jsonl
# run B: kill that recorder, start it again with -P 5, then
python3 docs/evidence/rt-control/run_rows.py B 10 80 build/rt-control/runB.jsonl
python3 docs/evidence/rt-control/summarize.py docs/evidence/rt-control/rows.csv build/rt-control/runA.jsonl build/rt-control/runB.jsonl
# afterwards: kill both by hand, then slmctl "start amber-vehicle-sim"; slmctl "start amber-recorder"
```
