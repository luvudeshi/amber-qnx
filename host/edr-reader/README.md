# Amber AI reader

Writes a plain-English reconstruction of one EDR record. Every sentence cites the recorded data it came from, and a deterministic checker drops any sentence it cannot match to that data.

```bash
make HOST=1
node host/edr-reader/reader.mjs                      # newest record in build/host/edr
node host/edr-reader/reader.mjs --seq 1 --out report.md
node host/edr-reader/reader.mjs --verify-cmd "build/host/edr-verify -d build/host/reader-test -j" --json
node host/edr-reader/test-citations.mjs              # checker unit tests (no model needed)
```

| Option | Default |
|---|---|
| `--verify-cmd "<cmd>"` | `build/host/edr-verify -d build/host/edr -j` (resolved from the repo root). Any command that prints `edr-verify -j` JSON works, for example over ssh to the target. Custom commands run in the current directory. |
| `--seq N` | newest record |
| `--model NAME` | `qwen2.5:3b` (local Ollama) |
| `--ollama URL` | `$OLLAMA_URL` or `http://127.0.0.1:11434` |
| `--out FILE` | stdout |
| `--json` | Markdown |
| `--allow-unpinned` | off: a record is refused when edr-verify had no pinned signer key |

Exit status: `0` report produced (also when Ollama is unreachable or returns something unusable: the deterministic narrative is used and the report says so). `2` the record failed integrity verification, the signer key was not pinned, the file is an erase tombstone, or a value the fact table reads is not a finite number (edr-verify prints a NaN or infinite float as `null`; the reader never reads it as 0), so no reconstruction is produced. `1` other errors (bad arguments, no JSON, unknown `--seq`, time zero not inside the pre-crash data). A tombstone passes edr-verify (`ok` true, `erased` true) because the hash chain is intact, but it holds no vehicle data. If the phase-2 file is a tombstone and the phase-1 file still has samples, the reader uses the phase-1 file and notes the tombstone.

## How it works
1. **Verify.** The reader runs `edr-verify -j` and refuses any record whose `ok` is false. It prints the failure status, such as `hash mismatch (record altered)`, and no narrative. It also refuses when `key_pinned` is not true (no `pubkey` in the record directory and no `-k`): the signature was then checked only against the key embedded in the record, so a record signed with any key would pass. `--allow-unpinned` overrides this; the report and F2 then say "authenticity NOT established". If other records in the store failed, the report says so and does not claim a verified hash chain.
2. **Fact table.** Plain JS computes 28 facts. `F1`..`F26` stay in their original order: speeds at time zero and before it, delta-V (max, at 100 ms and 250 ms), brake onset, braking deceleration, ABS, steering, throttle, belt, lateral acceleration, flags and integrity. All event times are aligned to `time_zero_ms` through `pre.t_ms`. Do not assume the buffer ends at time zero: the trigger fires up to 150 ms later. If the 5 s pre-crash buffer starts after -5.0 s, F7 is relabelled as the earliest sample, for example -4.85 s. If no sample lies within 5 ms of time zero the reader stops with an error. An empty delta-V array gives "not recorded" facts with no numbers. Yes/no facts (belt, airbag deployment flag, lock, brake, ABS, integrity, steering side) also carry a machine-readable state for the checker. `F27` is the commit phase (`phase 1`, `phase 2`, or not recorded). `F28` is the 10 Hz pre-crash window: sample count and the span from the first to the last `pre10` time, and "every 100 ms" only when every step is 100 ms. A record with no `pre10` samples says so.
3. **Model.** The prompt contains only the fact table, Part 563 context and strict rules. The model must return `{"sentences":[{"text","cites"}]}` through Ollama structured output, at temperature 0.1 with a fixed seed.
4. **Citation checker** (`checkSentence`). A sentence is dropped if any of these hold:
   - it has no cites, or it cites an unknown id
   - it contains a number that is not in one of *its own* cited facts. Units must agree (ms and s convert); a number followed by any other unit (mph, m/s2, km, ...) is dropped, and a bare number can only match a count (sequence, samples, points). Numbers must be digits: any spelled-out number ("ninety", "two", "forty-two") drops the sentence. The sentence may drop at most one displayed decimal (`0.90 g` can become `0.9 g` but not `1 g`) and may not add digits (`-42.14` for `-42.1`, `0.934 s` for `0.93 s`).
   - direction disagrees: a time said to be "before" / "after" time zero (or written with a minus sign) must match the fact; "left" / "right" and the sign of a steering angle or lateral g (+ = left) must match; a slowing delta-V may be stated as a magnitude but not with a `+` sign or as a gain.
   - it pairs a time with a measured value that no single cited fact holds together. Within each clause, each time is paired with the nearest value. For example, "76.0 km/h 2.5 s before time zero" is dropped when 76.0 km/h belongs to the -0.5 s fact. A duration with no before/after word from a value-less fact ("after braking for 0.93 s") is not paired. A value stated "at time zero" (or "time-zero speed") must come from a cited "at time zero" fact.
   - a value is named as a quantity (speed, delta-V, deceleration, lateral, throttle, steering) that its matching fact is not about; or it uses an order or extreme word (peak, maximum, mean, first, latest, last, still, continuously) that no cited fact uses for that value; "range", "constant" and similar are always dropped.
   - it contradicts a yes/no fact. Per clause, the reader finds the topic (belt, airbag, lock, ABS, brake, integrity) and counts negations (not, no, never, un-..., n't); the result must agree with the record. The airbag may only be described through its deployment flag. A sentence that mentions one of these topics must cite its fact.
   - it says the speed decreased or increased, but the cited speed facts do not change that way between the earliest and the latest of them. The sentence must cite at least two speed facts.
   - it uses speculative or banned wording: fault, blame ("too late", "failed to"), cause, intent, driver state, injury and occupant motion, other occupants, weather, other vehicles, impacts and objects (struck, collision, barrier, head-on, rear-ended), hedging, or value judgements and manoeuvre words such as "severe", "hard", "swerved".
   - it is not a plain string, contains Markdown/HTML control characters, or repeats an earlier sentence. Newlines and inline `[Fn]` markers are removed before checking.

   If fewer than 2 sentences survive, the reader retries the model once with the reasons. If the retry also fails, it uses a template narrative built only from facts, and that narrative is checked too.
5. **Report.** The Markdown report has an integrity line, the narrative with `[Fn]` markers, the fact table (id, fact, value, source field and index) and every rejected sentence with its reason.

The reader describes only the vehicle data in the record. It does not assign cause or fault.

## Known limitations
- The checker is a set of deterministic rules, not a parser. It checks numbers (unit, precision, direction), value-time pairing within a clause, quantity and order words, yes/no states and banned wording. Meaning spread across clauses, unusual negations ("lacked", "absence of") or statements with no number and no listed topic word can still pass.
- Yes/no checks count negation words per clause. A clause that negates something else next to a topic word can be wrongly rejected; the template narrative is then used.
- The banned-word list is a fixed English blocklist, not an allowlist. Speculation phrased in other words can get through.
- Spelled-out numbers are rejected outright, so a correct "one second before time zero" is dropped; the prompt asks for digits.
- A small local model (qwen2.5:3b) often computes numbers that are not in the facts, mislabels quantities or forgets to cite a fact. The checker drops these sentences, so a narrative may leave out some topics, and the template is used when fewer than 2 survive.
