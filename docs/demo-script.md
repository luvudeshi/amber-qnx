# Amber demo video: shot-by-shot script

Target length: 2:50 or less. Recorded in one session at 1440 x 900. The voice-over can be recorded live or added afterwards.

Story: a crash recorder must survive the crash that may cut its power. Amber runs on QNX 8.0. It records a crash and seals it within the 100 ms deadline, survives power cuts, refuses tampering, and explains the record in plain English with citations.

## Licence rule for everything on screen and in the voice-over

The QNX licence (section 4.6(i)) does not allow publishing QNX or filesystem timings, or comparing QNX with another OS. The 100 ms deadline may be named as a requirement, and on time or late verdicts may be shown. Measured figures may not.

- Never say or show a measured time: no commit times, no "it took X ms", no boot time, no "faster than Linux".
- Do not show `/data/edr/commit.log` or any file or log line that contains `commit_us`.
- Cut the boot wait in the edit. Do not show a clock or timer while QEMU boots.
- These are fine: counts, pass/fail, "sealed within the 100 ms deadline", crash physics (km/h, delta-V, g), and the slow-motion crash clock (crash time, not computer time).
- Don't pause on or screenshot the slow-motion frame before the record lands ("Waiting for the sealed record"). Until then the clock is hidden, so no number stands next to the wait.

## Before you record

Run `host/demo.sh` and fix anything it marks `fix`. It checks the VM, the dashboard, the records and Ollama, and it never starts or stops the VM.

- [ ] **QNX VM booted.** `host/qemu/run.sh build/vm` if it is not running. The console log shows `amber-verify: PASS` and `edr-recorder: armed`.
- [ ] **Dashboard open.** `host/demo.sh` prints the URL (normally http://127.0.0.1:8563/). The light at the top right is green and says it is connected to the vehicle.
- [ ] **Ollama running, model warm.** The Ollama app is open and `qwen2.5:3b` is installed. Run one reconstruction before you record, so the take does not start with the model loading.
- [ ] **Records state.** Records can't be erased, so the shelf keeps every rehearsal crash. One rehearsal crash on the shelf is fine. Don't say a record number in the voice-over: say "the new record". A clean shelf needs a freshly formatted evidence disk (`host/qemu/provision-edr-disk.sh build/vm --force`, which deletes every record). Agree that with whoever owns the VM first.
- [ ] **Power-cut results ready.** Have the plug-pull campaign results from the raw `sync=mandatory` disk, shown in the dashboard's power-cut panel or in a terminal (shot 5). If no campaign has run on the raw disk, cut shot 5. Don't show a result from the ordinary image disk as if it came from the raw disk.
- [ ] **Browser.** Chrome or Safari, window exactly 1440 x 900, zoom 100 %. Hide the bookmarks bar, close other tabs and hide extensions. To size Chrome: `osascript -e 'tell application "Google Chrome" to set bounds of front window to {0, 25, 1440, 925}'`.
- [ ] **Terminal.** One window, the same size, dark theme, font 18 pt or larger, prompt shortened (`PS1='$ '`), cleared. Prepare the commands of shots 2, 5 and 6 in your shell history.
- [ ] **Recorder.** QuickTime: File > New Screen Recording > Options: no microphone if you add the voice-over later, record the selected window or a 1440 x 900 region. OBS: canvas and output 1440 x 900, 30 fps, MP4 or MKV, CRF/quality "high", desktop audio off.
- [ ] **Quiet machine.** Do Not Disturb on, no notifications, no Dock bouncing, mouse pointer parked when you are not clicking.
- [ ] **Cue sheet.** In a second terminal, run `host/demo.sh scenes highway frontal`. Each time you press Enter it sends the next scenario, so you don't have to scroll to the buttons.

## The script

Times are cumulative. Narration is about 2.5 words per second, so each line fits its slot with room to breathe.

| # | Time | On screen | Action | Narration |
|---|---|---|---|---|
| 1 | 0:00 to 0:14 | Dashboard at the top: the test hall, car parked, empty road. | None. Slow zoom in the edit if you like. | "When a car crashes, its event data recorder must save what happened. But the crash can cut the power at any moment. Amber is a recorder built to survive that." |
| 2 | 0:14 to 0:34 | Terminal. First the end of the console log, then the process list. | `grep -E 'amber-edr-disk: mounted\|amber-verify: PASS\|edr-recorder: armed\|edr-mgr: serving\|decoy: infotainment up' build/vm/output/console.log \| tail -n 6` (shows the disk mount, `amber-verify: PASS`, `edr-recorder: armed`, `edr-mgr: serving /dev/edr` and the decoy starting; a plain `tail` shows only the decoy's repeating lines). Then `host/qemu/target.sh ssh 'pidin -f ab_pUVn' \| grep -E 'vehicle-sim\|edr-\|decoy'`. Cut the boot wait. | "This is QNX 8.0, running in QEMU. At boot it checks every stored record. Then the system launcher starts each part in order. The recorder runs at real-time priority 63, pinned to one core, under its own security type." |
| 3 | 0:34 to 0:48 | Dashboard, test hall at 100 km/h, live traces below. | Cue sheet: Enter sends `highway`. | "The simulated car sends its sensors to the recorder a hundred times a second. Amber keeps the last twenty seconds in memory and writes nothing until a real crash." |
| 4 | 0:48 to 1:18 | Test hall: barrier ahead, impact, slow motion with the delta-V curve, the amber flash, the record dropping onto the shelf, the note "Record sealed within the 100 ms deadline". | Cue sheet: Enter sends `frontal`. Impact comes about 7.5 seconds later. Let the whole sequence play. Don't click. | "Now the car brakes hard from 90 kilometres an hour and hits a barrier at about 60. The change in speed passes the trigger, and the recorder seals the pre-crash record at once. It's sealed within the 100 millisecond deadline. The crash is over the airbag threshold, so the record is locked. When the crash pulse ends, a second, complete record follows on the same hash chain." |
| 5 | 1:18 to 1:40 | Power-cut panel on the dashboard, or a terminal with the campaign total. | Scroll to the power-cut panel. Terminal fallback: `python3 host/plug-pull/campaign.py <campaign>/verdicts.txt` (prints `runs=N corrupt=0 ...`). | "Would a power cut break it? Our harness starts a crash, then kills the virtual machine at a random moment in the crash, often before the full record is saved. The records live on their own raw disk with the QNX Power-Safe filesystem, and the virtual disk passes every write straight to the host. *N* power cuts, zero corrupt files. Each record is whole, or cleanly absent." |
| 6 | 1:40 to 2:02 | Tamper attempts wall, every row stamped "Denied". Optional: a terminal line with a live denial. | Scroll to "Tamper attempts". Optional: `host/qemu/target.sh ssh 'on -T infot_t -u 1000:1000 cat /dev/edr/list'` (expected: "Operation not permitted", the secpol `edr:read` refusal). | "On the same QNX system, an untrusted infotainment app keeps trying to delete, rewrite or steal the records and the signing key. Every attempt fails: file permissions refuse the direct ones, and the QNX security policy refuses the rest." |
| 7 | 2:02 to 2:34 | Click the full record on the shelf. The investigation sheet opens: verified, the 5 seconds before impact, delta-V. Then the reconstruction appears, with citation tags and one sentence struck out by the checker. | Click the record with the yellow and black badge, then "Reconstruct with AI". Cut the wait while the model writes. Hover one citation tag. | "Investigators open the record. The signature and the hash chain are checked first. Then a small AI model, running on this computer, writes what happened. Every sentence must cite the record. A checker removes any sentence the data doesn't support, like this one." |
| 8 | 2:34 to 2:50 | Back to the top of the dashboard, the sealed record on the shelf. Title card: "Amber: crash event data recorder on QNX 8.0". | None. | "Amber: it seals the record within the deadline, survives the power cut, keeps out tampering, and tells you what happened with sources. Built on QNX 8.0." |

Shot 5's "*N*" is the number of runs in the campaign you show. Say the real count, and say "zero corrupt" only if the panel or terminal shows `corrupt=0`.

### Optional extra if a take runs short

Between shots 3 and 4 (about 8 seconds): send `hard-brake` from the cue sheet. "An emergency stop is not a crash. Nothing is recorded." The shelf stays the same. If the video would run over 2:50, leave it out.

## Fallbacks

| Problem | Fix |
|---|---|
| The light at the top right is grey or says it is not connected | vehicle-sim on the target restarts by itself (SLM). Wait a few seconds. If it stays grey, check `host/demo.sh`. vehicle-sim serves up to four clients at once, so close stray dashboards or `nc` sessions on port 5555 if more are open. |
| A scenario button does nothing | The dashboard answers "not connected" (HTTP 503) when it has no telemetry link. Fix the link first, then send the scenario again from the cue sheet. |
| The crash plays but no record lands on the shelf | Press "Check records again". If the record is still missing, run `host/qemu/target.sh ssh 'ls /data/edr'` off camera. Re-take the shot after one more crash. |
| The note says "after the 100 ms deadline" | Re-take the shot and keep the take honest. Don't edit the verdict. Check that nothing else heavy runs on the host during the take. |
| The reconstruction says it used the fixed summary | Ollama was not reachable or the model was not loaded. Open the Ollama app, run `ollama run qwen2.5:3b "hi"` once, then press "Reconstruct again". The fixed summary is still correct and still cites the record, so you may use it. Just don't call it AI in the voice-over. |
| The reconstruction takes too long | Cut the wait in the edit. Don't show or mention how long it took. |
| The tamper wall is empty or shows an error | The decoy runs as SLM component `amber-decoy`. Check `host/qemu/target.sh ssh 'slog2info -b decoy \| tail'`. Use the optional terminal denial in shot 6 instead. |
| No power-cut campaign on the raw disk yet | Drop shot 5 and give its time to shots 4 and 7. Don't present a dry run or a run on the image's own disk as the scorecard. |
| The VM is down | `host/qemu/run.sh build/vm`, wait for `edr-recorder: armed` in `build/vm/output/console.log`, then re-run `host/demo.sh`. |
| Rehearsing without QNX | `host/demo.sh --host` runs the host-only stack on port 8564. It is good for timing the takes. It has no QNX processes and no tamper log, so it can't film shots 2, 5 or 6. `host/demo.sh --host stop` stops it. |

## After recording

- Watch the whole video once only for numbers: any measured time on screen or in the voice-over must come out.
- Export at 1440 x 900 or 1080p, H.264, under 3:00.
- Stop what the demo script started: `host/demo.sh stop` (it stops only processes that `demo.sh` started itself; a dashboard it reused keeps running).
