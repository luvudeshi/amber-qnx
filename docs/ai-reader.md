# The AI reader

An investigator does not want 700 samples; they want to know what the car did. [`host/edr-reader/reader.mjs`](../host/edr-reader/reader.mjs) writes a short plain-English account of one record, and every sentence cites the recorded data it came from. A small language model writes the words. Deterministic code decides which words are allowed to stay.

The reader runs on the host, not on the target, and needs no network beyond a local [Ollama](https://ollama.com) server. It is plain Node (built-ins only).

The full rule list is in [`host/edr-reader/README.md`](../host/edr-reader/README.md). This page is the overview.

## Pipeline

```mermaid
flowchart LR
  V["edr-verify -j"] --> G{"verified,<br/>key pinned,<br/>not a tombstone?"}
  G -- no --> R["refuse: exit 2,<br/>no narrative"]
  G -- yes --> F["fact table F1..F28<br/>(plain JS)"]
  F --> M["local model<br/>qwen2.5:3b via Ollama"]
  M --> C["citation checker"]
  C -- "2 or more sentences pass" --> OUT["report"]
  C -- "fewer than 2" --> M2["retry once<br/>with the reasons"]
  M2 --> C2["citation checker"]
  C2 -- pass --> OUT
  C2 -- "fewer than 2" --> T["template narrative<br/>from the facts, also checked"]
  T --> OUT
  M -. "Ollama unreachable" .-> T
```

1. **Verify first.** The reader runs `edr-verify -j` (locally, or on the target over ssh) and only works on what it returns. It refuses, with exit status 2 and no narrative:
   - a record whose `ok` is false (it prints the failure, for example `hash mismatch (record altered)`);
   - any record when `key_pinned` is not true, because then the signature was only checked against the key inside the record itself (`--allow-unpinned` overrides this, and the report then says authenticity is not established);
   - an erase tombstone, which verifies but holds no vehicle data. If only the phase-2 file is a tombstone, the reader uses the phase-1 file and says so.

   If other records in the store failed, the report says so and does not claim a verified chain.
2. **Fact table.** Plain JavaScript computes 28 numbered facts from the record: speeds at time zero and before it, delta-V (largest, at 100 ms, at 250 ms), brake onset, braking deceleration, ABS, steering, throttle, belt, lateral acceleration, flags, integrity, the commit phase (F27) and the 10 Hz pre-crash window (F28). Every time is aligned to `time_zero_ms` through each sample's own `t_ms`. Each fact keeps the source field and index it came from.
3. **Model.** The prompt holds only the fact table, some Part 563 context and strict rules. The model must answer `{"sentences":[{"text","cites"}]}` through Ollama structured output, at temperature 0.1 with a fixed seed.
4. **Citation checker** (`checkSentence()`). A sentence is dropped if it has no cites or an unknown cite; if it contains a number that is not in one of its own cited facts (units, precision, before/after, left/right and sign all have to agree, and spelled-out numbers are not allowed); if it pairs a time with a value no single cited fact holds; if it names a value as the wrong quantity or uses an extreme word (peak, first, last ...) the fact does not use; if it contradicts a yes/no fact (belt, airbag flag, lock, brake, ABS, integrity); if it claims a speed change the cited speed facts do not show; or if it speculates (fault, blame, cause, intent, injury, other vehicles, objects struck, hedging, value judgements).
5. **Fallback.** If fewer than 2 sentences survive, the reader retries once with the reasons. If that also fails, or Ollama cannot be reached, it uses a template narrative built only from the facts, and checks that too. The report says which source was used.
6. **Report.** Markdown (or `--json`): an integrity line, the narrative with `[Fn]` markers, the fact table with sources, and every rejected sentence with its reason.

The reader describes only the vehicle data. It never assigns cause or fault.

## Run it

Install [Ollama](https://ollama.com) and pull the model once (optional: without it the template narrative is used):

```bash
ollama pull qwen2.5:3b
```

Records on the host (from `host/dev.sh` or `build/host/mkrecords`):

```bash
make HOST=1
build/host/mkrecords build/host/reader-demo frontal rear-end     # sample records, no target needed
node host/edr-reader/reader.mjs --verify-cmd "build/host/edr-verify -d build/host/reader-demo -j" --seq 1
```

Records on the QEMU target:

```bash
node host/edr-reader/reader.mjs \
  --verify-cmd "host/qemu/target.sh ssh /data/bin/edr-verify -d /data/edr -j" --seq 1 --out report.md
```

From the dashboard: open a record on the shelf, press "Reconstruct with AI", and the investigation sheet asks the server for `GET /api/report?seq=N`, which runs the same reader with the server's records command.

| Option | Default |
|---|---|
| `--verify-cmd "<cmd>"` | `build/host/edr-verify -d build/host/edr -j` |
| `--seq N` | newest record |
| `--model NAME` | `qwen2.5:3b` |
| `--ollama URL` | `$OLLAMA_URL` or `http://127.0.0.1:11434` |
| `--out FILE` | stdout |
| `--json` | Markdown output |
| `--allow-unpinned` | off |

Exit status: 0 a report was produced (also with the template narrative), 2 the record was refused, 1 other errors.

The checker has its own tests, which need no model:

```bash
node host/edr-reader/test-citations.mjs
```

## Limits

The checker is a set of deterministic rules, not a parser. Meaning spread across clauses, unusual negations, or speculation in words not on the blocklist can still get through. A small local model often makes up numbers or forgets citations; those sentences are dropped, so a narrative may leave topics out. See [`host/edr-reader/README.md`](../host/edr-reader/README.md#known-limitations).
