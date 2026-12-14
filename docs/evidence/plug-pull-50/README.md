# Plug-pull campaign: 50 runs

50 power cuts during a frontal crash, on the raw evidence disk (qnx6, mounted `sync=mandatory,icheck=enable`; QEMU drive `format=raw,cache=directsync,aio=threads`). The disk was formatted fresh before run 1, and the record chain then grew across all 50 runs.

**Recorder it ran on.** The repository was at commit e93624b (`meta.json`), with the recorder and record store as of 0ab443c. That recorder wrote record format version 2 (19,916 bytes) and used the earlier time zero. It predates the Part 563 time zero (c257e1b), the per-tick counters (9dd9344) and record format version 3 (6a9ce49), so this campaign is kept as published and not re-scored. The campaign on the current recorder is [plug-pull-20-v3](../plug-pull-20-v3/).

```
runs=50 corrupt=0 absent=0 pre_only=14 full=36 phase1_on_time=39 phase1_late=0 phase1_none=11
harness_errors=0
```

- **No corrupt store.** After every cut the disk passed `chkqnx6fs` and mounted, the boot check passed, and `edr-verify` accepted every record in the chain.
- **36 full, 14 pre-only, 0 absent.** In the 14 pre-only runs the cut landed after the phase-1 record was sealed and before the full record was.
- **Phase-1 none in 11 runs.** `score.py` reads the phase-1 result from `commit.log`, and the recorder appends to that file without an `fsync`. In 11 of the pre-only runs the cut took that line with it, even though the record itself survived. In all 50 runs, the recorder had already printed "commit within deadline" for the run's record on the serial console before the cut; see `phase1_console` in `runs.csv`. No run was late.

## Files

| File | What |
|---|---|
| `summary.txt` | The totals from `host/plug-pull/campaign.py`, plus the count of harness errors |
| `verdicts.txt` | One `score.py` line per run |
| `runs.csv` | One row per run: verdict, phase-1 result from `commit.log`, the phase-1 verdict printed on the console, the record's seq, the boot check result, and how the scenario was started |
| `meta.json` | Scenario, disk, drive flags, commit and finish date |

The published copy leaves out each run's kill delay, the campaign seed and the campaign's start and finish times. They stay with the unpublished results.

The recorder now syncs each `commit.log` line after the commit (9485292), so a cut no longer takes it. The [campaign after that fix](../plug-pull-20-synced-log/) logged a phase-1 verdict in every run.

## Run it again

```
host/qemu/campaign.sh -n 50 --provision
```

Each run cuts the power at a new random moment in the crash. Pass `--seed S` to make a campaign repeatable; the driver writes the seed to the unpublished `meta.json`.
