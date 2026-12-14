# Video storyboard: Amber (target 2:45, hard cap 2:48; Devpost limit < 3:00)

Rules for every frame and every spoken line:
- **No timings, latencies, durations of operations, throughput or benchmark numbers** (QNX licence 4.6(i)). Crop or blur terminal output, `pidin`/`slog2info` timestamp columns, boot-time banners and any dashboard field that shows one. Counts and PASS/FAIL only. The video timeline itself is fine; measured system timings are not.
- Show the **QNX 8.0 target** on screen (Stage 1 is pass/fail on "genuinely uses QNX"): `uname -a` banner, QEMU window title, the `qnx6` mount.
- Voiceover pace ~150 wpm (2.5 words/s). Each beat's VO must stay at or under its word budget.
- Placeholder tags (`P1`, `P3`, ...) match the Fill-in guide at the top of devpost.md. Still open here: P10, P11, P18, P30 (see "Still open" in devpost.md).

## The hook (0:00 to 0:15): real footage, no slides first

Split screen. Left: QEMU terminal on QNX 8.0. Right: Amber dashboard. A crash event fires and the record starts writing. **We kill the power mid-write** (`host/qemu/plug-pull.sh`: `kill -9` on QEMU after the recorder prints `CRASH_START`; plug-pull runs boot a raw qnx6 disk, not the `run.sh` vmdk). Hard cut to black. Jump-cut over the reboot (do not show boot timestamps). Verifier prints `chain: PASS`; scorecard reads `cuts: 90  corrupt: 0` (three campaigns: 20 + 50 + 20). The decoy tries `kill(<edr-recorder pid>, SIGKILL)`: **`decoy: ... -> EPERM (blocked)`**. Title card at 0:12: **"Amber: the crash recorder that survives the crash."**

## Beats

| # | Time | Duration | On-screen visuals | Voiceover | VO words (budget) |
|---|------|----------|-------------------|-----------|-------------------|
| 1 | 0:00 to 0:15 | 15 s | The hook above. Lower third: "QNX 8.0 · x86_64 QEMU". | "A car crashes. Mid-write, we cut the power. On reboot, the evidence still verifies. Another process tries to kill the recorder. QNX says no. This is Amber." | 27 (37) |
| 2 | 0:15 to 0:33 | 18 s | Motion graphic: "Pre-crash data: 5 s → 20 s (NHTSA rule, from 2028)", EU flag + "Crash data must be tamper-protected", then one chip shared by safety, infotainment and AI. Source captions on screen. | "After a crash, the recorder is often the only neutral witness. US rules now require four times more pre-crash data. The EU requires it to be tamper-protected. And the recorder now shares a chip with everything else." | 37 (45) |
| 3 | 0:33 to 0:50 | 17 s | Architecture diagram (README): sensors → recorder (QNX 8.0, `SCHED_FIFO` thread pinned to CPU 0, secpol type `edr_t`) → `/dev/edr` resource manager → qnx6 power-safe disk → signed chain → host reader + dashboard. Highlight each block as named. | "Amber runs on QNX 8.0. A pinned real-time thread, fenced off by a custom security policy, writes each crash to a power-safe disk. Every record is signed and linked to the one before." | 33 (42) |
| 4 | 0:50 to 1:12 | 22 s | Terminal: `host/demo.sh scenes highway hard-brake frontal` triggers a crash. Zoom on `event_N_pre.edr`, then `event_N_full.edr`, then `edr-verify` PASS. Dashboard row turns amber, then green. | "Here's a crash on the QNX target. Amber writes a short pre-record, then the full record, then seals it. Each record is signed and carries the previous record's hash, so anyone with the public key can check it offline." | 39 (55) |
| 5 | 1:12 to 1:35 | 23 s | Scorecard fills in (dashboard `#powercut`): `cuts: 90  corrupt: 0  chain: PASS`. Montage of cut → reboot → verify (jump cuts, blur any timing field). | "We didn't just trust the filesystem. We cut the power mid-write ninety times. Corrupt records: zero. After every reboot, an interrupted crash was either a valid pre-record or the full record." | 31 (57) |
| 6 | 1:35 to 1:57 | 22 s | Terminal: decoy (`infot_t`) reads `/dev/edr/1` → `EPERM (blocked)`; opens a record for writing → `EPERM (blocked)`; `kill` the recorder → `EPERM (blocked)` (<PLACEHOLDER P18: captured decoy / `slog2info -b edr_mgr` lines>). Then flip one byte on the host and rerun `edr-verify` → `hash mismatch (record altered)`. | "Now a rogue process on the same machine. It can't read the evidence, can't change it, and can't kill the recorder: QNX denies it. Edit a record offline, and verification fails at exactly that record." | 37 (55) |
| 7 | 1:57 to 2:20 | 23 s | Dashboard real-time panel (`#c-ontime`, `#c-late`): phase-1 commits on time / late; per tick `on time: <PLACEHOLDER P10>  late: <PLACEHOLDER P10>  missed: <PLACEHOLDER P10>`, then the control run with `late` > 0 (<PLACEHOLDER P11>; no control-run count is in the repo yet, so cut this half if it is still missing). Then the host AI reader: summary with citation tags; one uncited sentence in red, `REJECTED: no citation`. | "Every deadline is counted as on time or late, and a starved control run shows the counter catches lateness. On the host, never in the car, an AI reader explains the record, and any sentence without a citation is rejected." | 40 (57) |
| 8 | 2:20 to 2:40 | 20 s | Back to split screen, slow zoom out. End card: name, tagline, repo URL github.com/luvudeshi/amber-qnx (Apache-2.0), "Built on QNX 8.0", Luv Udeshi · Gatik Goyal · Tanush, "Automotive & Mobility". | "Stricter crash rules and software-defined cars both need evidence that is on time, survives power loss and shows tampering. That's what QNX is built for. Amber: the crash recorder that survives the crash." | 33 (50) |
| | 2:40 to 2:45 | 5 s | Hold end card silently (buffer). | none | 0 |

Total: 2:45 (hard cap 2:48). VO about 278 words against a 398-word budget; leave the slack as pauses.

## Captions plan

- Burn in open captions (many judges watch muted) **and** upload the `.srt` to YouTube as a separate caption track.
- Write `amber.srt` from the VO lines above, max 2 lines and 42 characters per line, each cue 1 to 6 s.
- Captions for on-screen terms: "QNX 8.0", "qnx6 sync=mandatory", "secpol type edr", "PASS", "DENIED". Show regulatory sources as small lower-third text in beat 2 (they are the law's numbers, not ours): "NHTSA 89 FR 102810 (2024); FR Doc. 2026-09849", "EU 2022/545, 2024/2220".
- Style: white text, semi-transparent black box, bottom-centre; move to top when the terminal's last lines are at the bottom.
- Check captions for timing numbers before export (none allowed, except the regulatory "20 s / 10 Hz" requirement, which is a quote of the law, not our measurement; keep it labelled as NHTSA's).

## Recording plan

### 1. QEMU terminal (asciinema for clean text, OBS for the power-cut moment)

```bash
# Terminal recordings: clean, re-renderable text, so you can crop timing columns
asciinema rec -c "host/demo.sh scenes highway hard-brake frontal" --idle-time-limit 2 clips/demo.cast
asciinema rec --idle-time-limit 2 clips/rogue.cast        # run rogue + tamper steps by hand
# Render .cast to GIF/MP4 (agg = asciinema gif generator)
agg --font-size 20 --theme monokai clips/demo.cast clips/demo.gif
ffmpeg -i clips/demo.gif -movflags faststart -pix_fmt yuv420p -vf "scale=trunc(iw/2)*2:trunc(ih/2)*2" clips/demo.mp4
```

- OBS (1920x1080, 30 fps, CRF ~18): record the **QEMU window + dashboard side by side** for beat 1 and beat 5, so the power cut, black screen and reboot are real footage, not a mock-up.
- Set terminal font to ≥ 18 pt and hide prompts that show hostnames or user paths.

### 2. Dashboard (Playwright, scripted and repeatable)

```js
// record-dashboard.mjs   (npm i -D playwright && npx playwright install chromium)
import { chromium } from 'playwright';
const browser = await chromium.launch();
const ctx = await browser.newContext({
  viewport: { width: 1920, height: 1080 },
  recordVideo: { dir: 'clips/', size: { width: 1920, height: 1080 } },
});
const page = await ctx.newPage();
await page.goto('http://127.0.0.1:8563/');   // host/server.mjs default; reuse the running one
// Hide any timing fields before recording (licence 4.6(i))
await page.addStyleTag({ content: '#scn-clock, #slowmo-ms { visibility: hidden !important; }' });   // check no other timing field shows
await page.waitForTimeout(2000);
await page.locator('#powercut').scrollIntoViewIfNeeded();   // one page, no tabs
await page.waitForTimeout(6000);
await page.locator('#tamper-list').scrollIntoViewIfNeeded();
await page.waitForTimeout(6000);
await ctx.close(); await browser.close();   // .webm saved in clips/
```

Note: port 8563 is the dashboard default and is taken on the shared VM. `host/demo.sh` reuses an Amber dashboard already on it; for a second one use `host/demo.sh --port N` with a free N.

### 3. Voiceover

- Record in a quiet room with a phone or USB mic: `vo/beat1.wav` … `vo/beat8.wav`, one take per beat.
- Normalise loudness: `ffmpeg -i vo/beatN.wav -af loudnorm=I=-16:TP=-1.5:LRA=11 vo/beatN_norm.wav`

### 4. Assemble with ffmpeg

```bash
# Convert each clip to a common format and trim it to its beat duration
ffmpeg -i clips/dashboard.webm -ss 00:00:01 -t 25 -r 30 -c:v libx264 -crf 18 -pix_fmt yuv420p -an beats/b5.mp4

# Side-by-side split screen (beat 1/8): QEMU left, dashboard right
ffmpeg -i clips/qemu_obs.mp4 -i clips/dashboard.mp4 -filter_complex \
  "[0:v]scale=960:1080:force_original_aspect_ratio=decrease,pad=960:1080:(ow-iw)/2:(oh-ih)/2[l];[1:v]scale=960:1080:force_original_aspect_ratio=decrease,pad=960:1080:(ow-iw)/2:(oh-ih)/2[r];[l][r]hstack" \
  -t 15 -r 30 -c:v libx264 -crf 18 -pix_fmt yuv420p beats/b1.mp4

# Blur a timing column if one slips into a clip (x,y,w,h from the frame)
ffmpeg -i beats/b4.mp4 -filter_complex "[0:v]crop=300:900:1500:100,boxblur=20[b];[0:v][b]overlay=1500:100" -c:a copy beats/b4_clean.mp4

# Join beats (all same codec/size/fps)
printf "file 'beats/b%d.mp4'\n" 1 2 3 4 5 6 7 8 > beats.txt
ffmpeg -f concat -safe 0 -i beats.txt -c copy video_noaudio.mp4

# Join voiceover in order and mix it under the video
printf "file 'vo/beat%d_norm.wav'\n" 1 2 3 4 5 6 7 8 > vo.txt
ffmpeg -f concat -safe 0 -i vo.txt -c copy vo_all.wav
ffmpeg -i video_noaudio.mp4 -i vo_all.wav -map 0:v -map 1:a -c:v copy -c:a aac -b:a 192k -shortest amber_raw.mp4

# Burn in captions (keep the .srt for YouTube too)
ffmpeg -i amber_raw.mp4 -vf "subtitles=amber.srt:force_style='FontSize=22,BorderStyle=3,Outline=1,Shadow=0,MarginV=40'" -c:a copy amber_final.mp4

# Verify duration is at most 2:48 (must print <= 168)
ffprobe -v error -show_entries format=duration -of default=nw=1:nk=1 amber_final.mp4
```

Note: if the VO for a beat runs longer than its clip, either pad the clip (`-vf tpad=stop_mode=clone:stop_duration=2`) or cut words. Do not speed up the VO.

### 5. Upload

- YouTube, **Public** or **Unlisted** (Devpost needs it viewable), title "Amber: the crash recorder that survives the crash | QNX Global Hackathon", upload `amber.srt` as English captions, paste the link into Devpost <PLACEHOLDER P30: URL>.
- Before upload, watch the final cut once with sound off looking only for numbers: anything that measures time is cut or blurred.
