# Amber demo video: shot-by-shot script

Target length: 2:45, never over 2:50. Recorded at 1440 x 900. The voice-over can be recorded live or added afterwards. Every shot has a caption of at most 7 words, so the video also works with the sound off.

Story: a crash recorder must survive the crash that may cut its power. Amber runs on QNX 8.0. It seals the crash record within the 100 ms deadline, survives power cuts, refuses tampering, and explains the record in plain English with citations.

## Licence rule for everything on screen and in the voice-over

The QNX licence (section 4.6(i)) does not allow publishing QNX or filesystem timings, or comparing QNX with another OS. The 100 ms deadline may be named as a requirement, and on time or late verdicts may be shown. Measured figures may not.

- Never say or show a measured time: no commit times, no "it took X ms", no boot time, no "faster than Linux".
- Do not show `/data/edr/commit.log` or any file or log line that contains `commit_us`.
- Do not show the output of `host/qemu/plug-pull.sh`: it prints the kill delay. Send it to `/dev/null` (shot 6).
- Cut the boot wait in the edit. Do not show a clock or timer while QEMU boots.
- These are fine: counts, pass/fail, "sealed within the 100 ms deadline", crash physics (km/h, delta-V, g), and the slow-motion crash clock (crash time, not computer time).
- Don't pause on or screenshot the slow-motion frame before the record lands ("Waiting for the sealed record"). Until then the clock is hidden, so no number stands next to the wait. In the 3D hall the clock sits in the title card at the top left.

## Before you record

Run `host/demo.sh` and fix anything it marks `fix`. It checks the VM, the dashboard, the records and Ollama, and it never starts or stops the VM.

**Which image.** Record on the hardened image, `build/vm-hardened`: `/system` is a signed, read-only QTD partition mounted trusted, pathtrust is on, and the security policy runs in secure mode (see [security.md](security.md#hardened-profile)). It passed its go/no-go check on Dec 14. The open image, `build/vm`, is the fallback: same recorder, same dashboard, same shots. Only one VM may run at a time, because both use ports 2222 and 5555. In the terminal, set `VM=build/vm-hardened` once (or `VM=build/vm` for the fallback); the commands below use `$VM`.

- [ ] **QNX VM booted.** `host/qemu/run.sh $VM` if it is not running (stop the other VM first: `kill "$(cat build/vm/output/qemu.pid)"`). The console log shows `amber-verify: PASS` and `edr-recorder: armed`. On the hardened image the boot check line also says `against the key in /system/etc/amber/pubkey`.
- [ ] **Dashboard open.** `host/demo.sh` prints the URL (normally http://127.0.0.1:8563/). The light at the top right is green and says it is connected to the vehicle.
- [ ] **Ollama running, model warm.** The Ollama app is open and `qwen2.5:3b` is installed. Run one reconstruction before you record, so the take does not start with the model loading.
- [ ] **Records state.** Records can't be erased, so the shelf keeps every rehearsal crash. One or two rehearsal crashes on the shelf are fine. Don't say a record number in the voice-over: say "the new record". A clean shelf needs a freshly formatted evidence disk (`host/qemu/provision-edr-disk.sh $VM --force`, which deletes every record). Agree that with whoever owns the VM first. On the hardened image a new disk also means a new signing key, so the image must be rebuilt with it pinned (the steps are in [security.md](security.md#hardened-profile)); otherwise the next boot check fails every new record.
- [ ] **Power-cut results ready.** Have the plug-pull campaign results from the raw `sync=mandatory` disk, shown in the dashboard's power-cut panel or in a terminal (shot 7). If no campaign has run on the raw disk, cut shot 5. Don't show a result from the ordinary image disk as if it came from the raw disk. The published campaigns ran on the open image (`build/vm`), not the hardened one: the narration says "we did that N times", which is true, but don't say they ran on the hardened image.
- [ ] **Browser.** Chrome or Safari, window exactly 1440 x 900, zoom 100 %. Hide the bookmarks bar, close other tabs and hide extensions. To size Chrome: `osascript -e 'tell application "Google Chrome" to set bounds of front window to {0, 25, 1440, 925}'`. Open the dashboard in a new tab (an old tab may still hold sealing verdicts from the previous evidence disk).
- [ ] **3D crash hall.** The test hall must be the 3D one: a dark crash lab with the red test car. It needs WebGL2 (Chrome and Safari have it); without it, or with `?view=2d`, the page draws the 2D hall. After loading, let it run for a few seconds with the car parked: it sets its own render quality from the frame rate, and the first seconds are the ones where it may step down.
- [ ] **Terminal.** One window, the same size, dark theme, font 18 pt or larger, prompt shortened (`PS1='$ '`), cleared. Prepare the commands of shots 3, 6 and 7 in your shell history.
- [ ] **Recorder.** QuickTime: File > New Screen Recording > Options: no microphone if you add the voice-over later, record the selected window or a 1440 x 900 region. OBS: canvas and output 1440 x 900, 30 fps, MP4 or MKV, CRF/quality "high", desktop audio off.
- [ ] **Quiet machine.** Do Not Disturb on, no notifications, no Dock bouncing, mouse pointer parked when you are not clicking.
- [ ] **No host load while recording.** The VM is emulated, so when the host is busy the whole VM pauses, and the recorder counts those pauses as late ticks (and a seal can come out late). Keep the Mac on power with the lid open, stop builds, campaigns, other dashboards' captures and any other agent's work on the VM, and close other Chrome windows, headless ones too (`pgrep -fl -- --headless`): the 3D hall needs the GPU and CPU to itself. Warm Ollama before, not during, a take. Reboot the VM just before recording so the dashboard's "since it armed" tick counts start at zero. Before each take, check the "Recorder ticks (100 Hz) on time / late / missed" row: if the late count is more than a handful, keep that row out of frame (shot 4 films the live traces above it) or reboot and retake. If a crash on the shelf shows "Sealed, but after the 100 ms deadline", don't film it as on time.
- [ ] **Cue sheet.** In a second terminal, run `host/demo.sh scenes highway frontal`. Each time you press Enter it sends the next scenario, so you don't have to scroll to the buttons.
- [ ] **Cold-open clip.** `docs/img/hero-crash.mp4` (the crash-to-seal clip, filmed in the 3D hall on the hardened image) is in the repo. It runs about 18 s: the drive, the approach with the late steer, the slow-motion replay, the amber and the drop. Shot 1 has 8 s: start it at the cut to the high-speed camera and cut from the middle of the replay to the amber flood, or let shot 1 run longer and take the time from shot 2.
- [ ] **Numbers for the end card.** Copy them from the numbers strip at the top of [README.md](../README.md) on the day you record, so the card matches the published evidence. Don't type them from memory.
- [ ] **Live power cut.** Shot 6 is its own take, recorded right after a fresh boot and before any other crash in that boot: the harness cuts the power at the first `CRASH_START` it finds in this boot's console log.

## The script

Times are cumulative. Narration is about 2.5 words per second, so each line fits its slot with room to breathe. Burn the caption into the bottom of the frame for the whole shot (white on a dark bar, sentence case).

| # | Time | On screen | Action | Caption (max 7 words) | Narration |
|---|---|---|---|---|---|
| 1 | 0:00 to 0:08 | Cold open: the crash-to-seal clip (`docs/img/hero-crash.mp4`). The 3D hall's high-speed camera: the car hits the barrier in slow motion, the frame turns to amber and the record drops onto the shelf. | None. Start on the first frame, no title before it. | The record must survive the crash | "A crash can cut a car's power at any moment. The crash record has to survive that." |
| 2 | 0:08 to 0:18 | Dashboard at the top: the 3D crash hall, the car parked under the lights while the camera circles it. Title overlay "Amber". | None. | Amber: a crash recorder on QNX 8.0 | "This is Amber, an event data recorder built on QNX 8.0. It seals the crash, survives the power cut and keeps out tampering." |
| 3 | 0:18 to 0:24 | Split screen, 6 seconds. Left: two `pidin` lines, with `63f` and `edr_run_t` highlighted on the recorder (`edr_t` on the open image) and `10r` and `infot_t` on the decoy. Right: the dashboard. | Off camera: `host/qemu/target.sh ssh 'pidin -f ab_pUVn' \| grep -E 'edr-recorder\|decoy'`. Film or screenshot the two lines; highlight in the edit. | Recorder 63f; hostile app, same core | "Priority 63, its own security type. A hostile app shares its core." |
| 4 | 0:24 to 0:36 | Dashboard, 3D hall at 100 km/h: tracking shots, a lane change, the velocity and acceleration arrows over the car, the instrument card (g-g circle, energy, distance to stop, vehicle dynamics). Live traces below. | Cue sheet: Enter sends `highway`. | 100 samples a second, nothing written yet | "The simulated car sends a hundred samples a second. Amber keeps the last twenty seconds in locked memory, and writes nothing until a real crash." |
| 5 | 0:36 to 1:04 | 3D hall: the long-lens approach shot with the barrier in the foreground, the hard braking and a late steer to the left, then the cut to the high-speed side camera: the impact slowed 20 times with the delta-V curve on the instrument card, the amber flood, "Record N, sealed, signed and chained", the block dropping onto the shelf, the note "Record N sealed within the 100 ms deadline". | Cue sheet: Enter sends `frontal`. Impact comes about 7.5 seconds later; trim the approach in the edit. Cut the frames that say "Waiting for the sealed record". The replay runs 5 s; let it and the seal play. Don't click. | Sealed within the 100 ms deadline | "Now the car brakes hard and hits a barrier. The change in speed crosses the Part 563 trigger, and the recorder seals the pre-crash record at once, within the 100 millisecond deadline. The crash is over the airbag threshold, so the record is locked. When the crash pulse ends, a complete record follows on the same hash chain." |
| 6 | 1:04 to 1:24 | Live power cut, its own take (see the checklist). Terminal and dashboard side by side: the crash starts, the dashboard loses the vehicle mid-crash. Cut the reboot. Then the console's `amber-verify: PASS` line and the new record on the shelf. | Terminal: `host/qemu/plug-pull.sh --serial $VM/output/console.log --pid "$(cat $VM/output/qemu.pid)" >/dev/null 2>&1 &`, then Enter on the cue sheet for `frontal`. After the cut: `host/qemu/run.sh $VM`, wait off camera, then `grep 'amber-verify:' $VM/output/console.log`. | Power cut mid-crash. Record still whole. | "Now we pull the plug in the middle of the crash. The virtual machine dies at a random moment. After the reboot, the boot check verifies every record, and the crash record is whole." |
| 7 | 1:24 to 1:36 | Power-cut panel on the dashboard, or a terminal with the campaign total. | Scroll to the power-cut panel. Terminal fallback: `python3 host/plug-pull/campaign.py <campaign>/verdicts.txt` (prints `runs=N corrupt=0 ...`). | *N* power cuts, 0 corrupt records | "We did that *N* times on the raw evidence disk. Zero corrupt records, and every logged phase-one seal within the deadline." |
| 8 | 1:36 to 1:56 | Tamper attempts wall, every tile stamped "Denied". On the hardened image it has two more tiles: "Replace the recorder program" (read-only filesystem) and "Run a copied payload" (pathtrust). Optional: a terminal line with a live denial. | Scroll to "Tamper attempts". Optional: `host/qemu/target.sh ssh "edr-ctl erase 1; slog2info -b edr_mgr | grep 'no edr:erase'"` (hardened image: "Operation not permitted" even for root's login, and the log line `DENIED erase 1: no edr:erase (... user_root_t)` shows it was the security type, not the lock), or `host/qemu/target.sh ssh 'on -T infot_t -u 1000:1000 cat /dev/edr/list'` (either image: the secpol `edr:read` refusal). | Every tamper attempt denied by QNX | "On the same QNX system, a compromised infotainment app keeps trying to delete, rewrite or steal the records, replace the recorder, and kill it. Every attempt fails: file permissions, a signed read-only system partition, pathtrust and the QNX security policy each stop their share." On the open image, say the old line: "...and to kill the recorder. Every attempt fails: file permissions stop the direct ones, and the QNX security policy stops the rest." |
| 9 | 1:56 to 2:28 | Click the full record on the shelf. The investigation sheet opens: verified, the 5 seconds before impact, delta-V. Then the reconstruction appears, with citation tags and one sentence struck out by the checker. | Click the record with the yellow and black badge, then "Reconstruct with AI". Cut the wait while the model writes. Hover one citation tag. | Verified first, then explained with citations | "Investigators open the record. The signature and the hash chain are checked first. Then a small AI model, running on this computer, writes what happened. Every sentence must cite the record. A checker removes any sentence the data doesn't support, like this one." |
| 10 | 2:28 to 2:45 | End card on the dark amber background: "Amber: crash event data recorder on QNX 8.0", the numbers strip from the README, and the repository URL `github.com/luvudeshi/amber-qnx`. | None. Hold the card for the whole slot. | github.com/luvudeshi/amber-qnx | "Amber: sealed within the deadline, whole after a power cut, closed to tampering, and explained with sources. Built on QNX 8.0." |

Shot 6: say "whole" only if the new record is on the shelf (phase 1 only or full). If the event is cleanly absent (the cut came before the seal), say "cleanly absent, never corrupt" instead, or retake. If the boot check says `FAIL`, stop and keep the evidence: that is a finding, not a retake.

Shot 7: the power-cut panel shows only the newest campaign (20 cuts), while the README strip adds up all four (110). Pick one and say it: "110 times across four campaigns" over the README strip numbers (or an overlay of them), or "20 times" if the panel stays on screen. Don't mix the two. Say "zero corrupt" only if what is on screen shows `corrupt=0` or 0 corrupt.

Shot 9: the checker does not remove a sentence in every run (the README's screenshot is a run where it removed none). Say "like this one" only if a struck-out sentence is on screen; otherwise end the line at "doesn't support".

Shot 10: make the repository public before the video is published, or the URL leads nowhere.

### Optional extra if a take runs short

Between shots 4 and 5 (about 8 seconds): send `hard-brake` from the cue sheet. Caption "Hard braking is not a crash". "An emergency stop is not a crash. Nothing is recorded." The shelf stays the same. Use it only if the video stays at 2:50 or less.

## Fallbacks

| Problem | Fix |
|---|---|
| The light at the top right is grey or says it is not connected | vehicle-sim on the target restarts by itself (SLM). Wait a few seconds. If it stays grey, check `host/demo.sh`. vehicle-sim serves up to four clients at once, so close stray dashboards or `nc` sessions on port 5555 if more are open. |
| A scenario button does nothing | The dashboard answers "not connected" (HTTP 503) when it has no telemetry link. Fix the link first, then send the scenario again from the cue sheet. |
| The crash plays but no record lands on the shelf | Press "Check records again". If the record is still missing, run `host/qemu/target.sh ssh 'ls /data/edr'` off camera. Re-take the shot after one more crash. |
| The note says "after the 100 ms deadline" | Re-take the shot and keep the take honest. Don't edit the verdict. Check that nothing else heavy runs on the host during the take. |
| The reconstruction says it used the fixed summary | Ollama was not reachable or the model was not loaded. Open the Ollama app, run `ollama run qwen2.5:3b "hi"` once, then press "Reconstruct again". The fixed summary is still correct and still cites the record, so you may use it. Just don't call it AI in the voice-over. |
| The reconstruction takes too long | Cut the wait in the edit. Don't show or mention how long it took. |
| The tamper wall is empty or shows an error | The decoy runs as SLM component `amber-decoy`. Check `host/qemu/target.sh ssh 'slog2info -b decoy \| tail'`. Use the optional terminal denial in shot 8 instead. |
| No power-cut campaign on the raw disk yet | Drop shot 7 and give its time to shots 5 and 9. Don't present a dry run or a run on the image's own disk as the scorecard. |
| The live power cut fires at once | The console log already had a `CRASH_START` from this boot. Reboot (`host/qemu/run.sh $VM`) and start shot 6 again before any other crash. |
| The VM is down | `host/qemu/run.sh $VM`, wait for `edr-recorder: armed` in `$VM/output/console.log`, then re-run `host/demo.sh`. |
| The hardened image misbehaves (boot check fails, the dashboard can't read records, the decoy is missing) | Switch to the open image: `kill "$(cat build/vm-hardened/output/qemu.pid)"`, then `host/qemu/run.sh build/vm`, set `VM=build/vm` and re-run `host/demo.sh`. Use the open-image wording in shots 3 and 8. |
| Rehearsing without QNX | `host/demo.sh --host` runs the host-only stack on port 8564. It is good for timing the takes. It has no QNX processes and no tamper log, so it can't film shots 3, 6, 7 or 8. `host/demo.sh --host stop` stops it. |

## After recording

- Watch the whole video once only for numbers: any measured time on screen or in the voice-over must come out.
- Export at 1440 x 900 or 1080p, H.264, 2:50 or less.
- Stop what the demo script started: `host/demo.sh stop` (it stops only processes that `demo.sh` started itself; a dashboard it reused keeps running).
