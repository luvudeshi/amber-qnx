# Plug-pull campaign: 20 runs

20 power cuts during a frontal crash, on the raw evidence disk (qnx6, mounted `sync=mandatory,icheck=enable`; QEMU drive `format=raw,cache=directsync,aio=threads`). The disk was formatted fresh before run 1, and the record chain then grew across all 20 runs.

**Recorder it ran on.** The repository was at commit 899f768 (`meta.json`), with the recorder and record store as of 0ab443c. That recorder wrote record format version 2 (19,916 bytes) and used the earlier time zero. It predates the Part 563 time zero (c257e1b), the per-tick counters (9dd9344) and record format version 3 (6a9ce49), so this campaign is kept as published and not re-scored. The campaign on the current recorder is [plug-pull-20-v3](../plug-pull-20-v3/).

```
runs=20 corrupt=0 absent=0 pre_only=5 full=15 phase1_on_time=15 phase1_late=0 phase1_none=5
harness_errors=0
```

- **No corrupt store.** After every cut the disk passed `chkqnx6fs` and mounted, the boot check passed, and `edr-verify` accepted every record in the chain.
- **15 full, 5 pre-only.** In the 5 pre-only runs the cut landed after the phase-1 record was sealed and before the full record was.
- **Phase-1 none in the 5 pre-only runs.** `score.py` reads the phase-1 result from `commit.log`, and the recorder appends to that file without an `fsync`. So the cut took the newest `commit.log` line with it, even though the record itself survived. In all 5 runs the recorder had already printed "commit within deadline" for that record on the serial console before the cut; see `phase1_console` in `runs.csv`.

## Files

| File | What |
|---|---|
| `summary.txt` | The totals from `host/plug-pull/campaign.py`, plus the count of harness errors |
| `verdicts.txt` | One `score.py` line per run |
| `runs.csv` | One row per run: verdict, phase-1 result from `commit.log`, the phase-1 verdict printed on the console, the record's seq, the boot check result, and how the scenario was started |
| `meta.json` | Scenario, disk, drive flags and finish date |

`meta.json` names commit 899f768: the campaign started a moment before `host/qemu/campaign.sh` was committed in c2515a9, and the script was not changed in between.

The published copy leaves out each run's kill delay, the campaign seed and the campaign's start and finish times. They stay with the unpublished results.

The recorder now syncs each `commit.log` line after the commit (9485292), so a cut no longer takes it. The [campaign after that fix](../plug-pull-20-synced-log/) logged a phase-1 verdict in every run.

## Run it again

```
host/qemu/campaign.sh -n 20 --provision
```

Each run cuts the power at a new random moment in the crash. Pass `--seed S` to make a campaign repeatable; the driver writes the seed to the unpublished `meta.json`.
