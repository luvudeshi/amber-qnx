# Plug-pull campaign: 20 runs, record format 3

20 power cuts during a frontal crash on the current recorder, on the raw evidence disk (qnx6, mounted `sync=mandatory,icheck=enable`; QEMU drive `format=raw,cache=directsync,aio=threads`). It is the first campaign with record format 3 (tombstones bind their flags), the Part 563 time zero, the per-tick counters and a boot check that requires a pinned key (`edr-verify -c -K`).

**Recorder it ran on.** The image (`build/vm`, `SECPOL=open`) was built at commit 07568e8. The evidence disk was wiped and formatted fresh before run 1 (`host/qemu/campaign.sh --provision`), and the record chain then grew across all runs.

```
runs=20 corrupt=0 absent=0 pre_only=11 full=9 phase1_on_time=20 phase1_late=0 phase1_none=0
harness_errors=5
```

- **No corrupt store.** After every cut the disk passed `chkqnx6fs` and mounted, the boot check printed `amber-verify: PASS` with `-K`, and `edr-verify` accepted every record in the chain. A host copy of the final store (seq 1 to 20) verifies with `-K` as full intact.
- **9 full, 11 pre-only, 0 absent.** In the pre-only runs the cut landed after the phase-1 record was sealed and before the full record was. The share of pre-only runs is higher than in the earlier campaigns because phase 2 is now sealed once the 250 ms window after time zero has been recorded (up to 300 ms for a long event), so more of the 0 to 400 ms cut window falls before it.
- **Phase-1 verdict logged in all 20 runs, all on time.** It agrees with the verdict the recorder printed on the serial console before the cut (`phase1_console` in `runs.csv`).
- **No run came out cleanly absent**, as in the earlier campaigns: the phase-1 file was already on the disk when the power went. A cut inside the phase-1 commit is covered by the host tests (`tests/test_store.c`, `tests/test_crashpoints.c`), not on the target.

## Two sessions and 5 harness errors

The laptop that runs QEMU had its lid closed and went in and out of sleep during the campaign. A sleeping host freezes the whole VM, so in 5 runs `plug-pull.sh` gave up waiting for `CRASH_START` and the driver counted a harness error, never a verdict. Each of the 5 matches a sleep in the host's power log. No record of those runs reached the disk (the next scored run's seq follows on without a gap), and the following boot verified the whole chain as usual.

To reach 20 scored cuts, a second session (`campaign.sh -n 5`, without `--provision`) continued the same chain on the same image and disk:

| Session | Runs | Scored | Harness errors | Records |
|---|---|---|---|---|
| 1 | 20 | 15 | 5 | seq 1 to 15, fresh disk |
| 2 | 5 | 5 | 0 | seq 16 to 20, chain continued |

`verdicts.txt` holds the 20 scored lines in order, and `summary.txt` is `host/plug-pull/campaign.py` over them. `runs.csv` lists all 25 runs, with the session in the first column.

## Files

| File | What |
|---|---|
| `summary.txt` | The totals from `host/plug-pull/campaign.py`, plus the count of harness errors |
| `verdicts.txt` | One `score.py` line per scored run |
| `runs.csv` | One row per run: session, run, verdict, phase-1 result from `commit.log`, the phase-1 verdict printed on the console, the record's seq, the boot check result, how the scenario was started, and a note for harness errors |
| `meta.json` | Scenario, disk, drive flags, record format, boot check, commits, the two sessions and the finish date |

The published copy leaves out each run's kill delay, the campaign seeds and the campaigns' start and finish times. They stay with the unpublished results.

## Run it again

```
host/qemu/campaign.sh -n 20 --provision
```

Each run cuts the power at a new random moment in the crash. Keep the host awake (lid open, on power) or expect harness errors like the ones above. Pass `--seed S` to make a campaign repeatable; the driver writes the seed to the unpublished `meta.json`.
