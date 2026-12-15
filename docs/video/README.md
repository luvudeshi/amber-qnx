# Demo video

The demo video (under 3:00, 1920x1080, 30 fps) is cut only from real footage of Amber running on QNX 8.0 in a QEMU x86_64 VM. That footage is the serial console and target terminal, the dashboard connected to the live target, and a live power cut followed by the boot-time check.

- `narration.md` is the teleprompter script. It has one line per shot, the time window for each line, and what is on screen. It is written to be read aloud for a re-voice.
- How it was built:
  - `tools/capture-scene.mjs` films the dashboard scenes. A terminal recorder captured the target shells.
  - An EDL-driven ffmpeg toolkit cut the clips, added captions, overlays and masks, mixed the voice-over, and checked loudness and duration.
  - The voice-over is synthetic and is meant as a placeholder until the re-voice.
- Licence rule (4.6(i)) applied in the cut:
  - No measured times, benchmark figures or OS comparisons appear anywhere.
  - The only figures allowed are counts, PASS/FAIL, on-time/late verdicts, the 100 ms deadline (stated as a requirement), the law's own figures, and the simulated crash physics.
  - Running scenario clocks, the model name, a host path and the host OS name are masked in the footage.
- No media is committed to git. The rendered video, subtitles and footage are kept outside the repo.
