# Video notes: Amber

**The shot list is `docs/demo-script.md` in the repo. Luv records from it; this file is not a second script.** These are the notes around it: licence-safe recording, length, captions, upload.

## Record

- **Image:** the hardened image (`build/vm-hardened`), as the script says; it passed its go/no-go check on Dec 14. Fallback is the open image with the script's open-image wording (shots 3 and 8).
- **Before the take:** run the script's "Before you record" checklist (`host/demo.sh` all `ok`, Ollama warm, VM rebooted, host on power with the lid open and idle). Shot 6 (live power cut) is its own take right after a fresh boot.
- **Numbers on screen and in the voice-over** come from the README numbers strip on the day: 110 power cuts, 0 corrupt, 11 of 11 tamper kinds denied on the hardened image (153 of 153 attempts), 94 of 94 logged phase-1 seals on time. Shot 7: say "110 times across four campaigns" with the strip numbers, or "20 times" if the dashboard panel (newest campaign only) stays on screen. Never mix the two. Don't say the campaigns ran on the hardened image.
- **Dashboard 3D crash view: in progress.** Film the current test-hall view as the script describes. Only use the 3D view if it lands on `main` before recording and passes the timing check below; otherwise don't show or mention it.

## Licence-safe (QNX licence 4.6(i))

- No measured time anywhere: no commit, fsync, boot, reconstruction or "it took X" times; no comparison with another OS.
- Don't show `commit.log` or any line with `commit_us`; send `host/qemu/plug-pull.sh` output to `/dev/null` (it prints the kill delay); cut the boot wait; crop `pidin`/`slog2info` timestamp columns.
- Fine: counts, PASS/FAIL, on time/late verdicts, the law's figures labelled as the law's, and crash physics from the simulated event (km/h, delta-V, g, the −37.7 km/h at 110 ms crash-pulse point).
- Don't pause on the slow-motion frame before the record lands.
- If the per-tick "late" count on the dashboard is more than a handful, keep that row out of frame or retake (host pauses show up as late ticks).
- Music: none, or YouTube Audio Library only.

## Length

- Script target 2:45, never over 2:50; Devpost limit is under 3:00.
- Check before upload: `ffprobe -v error -show_entries format=duration -of default=nw=1:nk=1 amber_final.mp4` must print ≤ 170.
- Over length? Drop the script's optional hard-brake extra first, then trim shot 9's model wait. Never speed up the voice-over.

## Captions

- Burn in the script's per-shot captions (≤ 7 words, white on a dark bar, bottom) so it works muted.
- Also upload an `.srt` of the narration to YouTube as English captions (≤ 2 lines, ≤ 42 characters per line).
- Check the captions for timing numbers, same rule as above.

## Upload checklist

- [ ] Watched once with sound off looking only for numbers: any measured time removed.
- [ ] Exported 1440 x 900 or 1080p, H.264, duration check passed.
- [ ] Repo is public before the video goes live (the end card shows `github.com/luvudeshi/amber-qnx`).
- [ ] YouTube: Public or Unlisted, title "Amber: the crash recorder that survives the crash | QNX Global Hackathon", `.srt` uploaded.
- [ ] URL pasted into devpost.md (P30), the Devpost form and the README "Demo video" link.
- [ ] Opened the link logged out: it plays.
- [ ] `host/demo.sh stop` after recording.
