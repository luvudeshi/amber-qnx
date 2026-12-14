# Plug-pull campaign: 20 runs, commit.log synced

20 power cuts during a frontal crash, on the raw evidence disk (qnx6, mounted `sync=mandatory,icheck=enable`; QEMU drive `format=raw,cache=directsync,aio=threads`). This is the first campaign with the recorder that syncs each `commit.log` line after the commit (9485292). It continued the record chain already on the disk (newest seq 57 at the start), so its records are seq 58 to 77.

**Recorder it ran on.** The repository was at commit 62859f0 (`meta.json`), with the recorder and record store as of 9485292. That recorder wrote record format version 2 (19,916 bytes) and used the earlier time zero. It predates the Part 563 time zero (c257e1b), the per-tick counters (9dd9344) and record format version 3 (6a9ce49), so this campaign is kept as published and not re-scored. The campaign on the current recorder is [plug-pull-20-v3](../plug-pull-20-v3/).

```
runs=20 corrupt=0 absent=0 pre_only=3 full=17 phase1_on_time=20 phase1_late=0 phase1_none=0
harness_errors=0
```

- **No corrupt store.** After every cut the disk passed `chkqnx6fs` and mounted, the boot check passed, and `edr-verify` accepted every record in the chain.
- **17 full, 3 pre-only, 0 absent.** In the 3 pre-only runs the cut landed after the phase-1 record was sealed and before the full record was.
- **Phase-1 verdict logged in all 20 runs, all on time.** In the earlier campaigns ([20 runs](../plug-pull-20/), [50 runs](../plug-pull-50/)) the recorder appended to `commit.log` without an `fsync`, so a cut could take the newest line and `score.py` counted the run as phase-1 none. With the line synced, every run's phase-1 result reached the disk, and it agrees with the verdict the recorder printed on the serial console (`phase1_console` in `runs.csv`).

## Files

| File | What |
|---|---|
| `summary.txt` | The totals from `host/plug-pull/campaign.py`, plus the count of harness errors |
| `verdicts.txt` | One `score.py` line per run |
| `runs.csv` | One row per run: verdict, phase-1 result from `commit.log`, the phase-1 verdict printed on the console, the record's seq, the boot check result, and how the scenario was started |
| `meta.json` | Scenario, disk, drive flags, commit and finish date |

The published copy leaves out each run's kill delay, the campaign seed and the campaign's start and finish times. They stay with the unpublished results.

## Run it again

```
host/qemu/campaign.sh -n 20
```

Each run cuts the power at a new random moment in the crash. Pass `--seed S` to make a campaign repeatable; the driver writes the seed to the unpublished `meta.json`. Add `--provision` to start from a freshly formatted disk instead of continuing the chain.
