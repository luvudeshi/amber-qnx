# Submission checklist: Amber (QNX Global Hackathon)

**Deadline: Dec 15 2026, 2:00 PM ET = 1:00 PM CST (Austin).** Aim to submit by 11:00 AM CST; Devpost lets you edit until the deadline.
Owner column: put one name per line (Luv / Gatik / Tanush). `<WHO>` = not yet assigned.

## A. Devpost entry

- [ ] Project name changed from "Untitled" (recommended: "Amber: the crash recorder that survives the crash"). Owner: <WHO>
- [ ] Tagline (≤ 200 chars) pasted from devpost.md. Owner: <WHO>
- [ ] Category: **Automotive & Mobility**, one category only. Owner: <WHO>
- [ ] Description sections pasted from devpost.md, every `<PLACEHOLDER>` filled. Search the text for "PLACEHOLDER" and expect 0 results. Owner: <WHO>
- [ ] "Evidence of QNX use" section present: files, functions and output for each QNX feature. Owner: <WHO>
- [ ] "Built with" tags entered. Owner: <WHO>
- [ ] Thumbnail/gallery images (hero crash-to-seal GIF frame, dashboard scorecard, architecture diagram), checked for timings. Owner: <WHO>
- [ ] All three teammates added to the Devpost project and have accepted the invite. Owner: Luv (captain)
- [ ] Every teammate is registered for the hackathon on Devpost. Owner: each person
- [ ] Any submission form questions answered (country, eligibility, etc.). <PLACEHOLDER: check the form on qnx.devpost.com for extra required fields>. Owner: <WHO>
- [ ] Submitted (not just saved as draft). Confirmation email received. Owner: Luv

## B. Repository

- [ ] Repo **public** (luvudeshi/amber-qnx is private right now). Owner: Luv
- [ ] Licence (Apache-2.0, `LICENSE` present; Monocypher is BSD-2-Clause or CC0) **detected in the GitHub About sidebar** once public. Owner: <WHO>
- [ ] README has build/run instructions naming **QNX 8.0**, the **target (x86_64 QEMU)** and the **toolchain (QNX SDP 8.0, qcc variant)**. Owner: <WHO>
- [ ] README front door: one-paragraph pitch, hero GIF, architecture diagram, `host/demo.sh` quick start, link to video. Owner: <WHO>
- [ ] README claims match what the code does (WS "README overclaims + safety case"). Owner: <WHO>
- [ ] Repo link on Devpost works in a logged-out browser. Owner: <WHO>
- [ ] Final `main` builds clean from a fresh clone on the QEMU target. Owner: Luv (has the VM)
- [ ] No secrets committed (private signing key, tokens, `.env`). The pinned **public** key only. Owner: <WHO>

## C. Video

- [ ] Length **under 3:00** (script target 2:45, never over 2:50; `ffprobe` ≤ 170 s). Owner: Luv
- [ ] Recorded by Luv from `docs/demo-script.md` on the **hardened image** (see video.md for the notes). Owner: Luv
- [ ] Shows Amber **running on the QNX 8.0 target** (QEMU window, `pidin`, boot check). Owner: Luv
- [ ] End-card numbers copied from the README strip on the day (110 cuts, 0 corrupt, 11 of 11 tamper kinds, 94 of 94 phase-1 seals). Owner: Luv
- [ ] Uploaded to **YouTube**, Public or Unlisted, link pasted on Devpost and in the README. Owner: <WHO>
- [ ] Captions burned in and `.srt` uploaded. Owner: <WHO>
- [ ] No copyrighted music without a licence (use YouTube Audio Library or none). Owner: <WHO>

## D. QNX licence compliance (team rule: counts and verdicts only)

### 4.6(g): no redistribution of QNX SDP headers or binaries
- [ ] No SDP headers in the repo: `git ls-files | grep -Ei '(^|/)(target|host)/qnx|/usr/include/(sys/neutrino|sys/procmgr|secpol)'` returns nothing. <PLACEHOLDER: adjust to the SDP install layout>. Owner: <WHO>
- [ ] No QNX binaries/images committed: `git ls-files | grep -Ei '\.(ifs|img|qcow2|vmdk|so(\.[0-9]+)?|a)$'` reviewed; nothing from the SDP. Owner: <WHO>
- [ ] Check git **history** too, not just HEAD: `git log --all --stat --diff-filter=A | grep -Ei '\.(ifs|img|qcow2|h)$'` reviewed. If anything is found, rewrite history only by team agreement (never force-push without it, per coordination rules). Owner: <WHO>
- [ ] Build instructions tell judges to install their own QNX SDP 8.0 (free non-commercial licence). We do not ship it. Owner: <WHO>
- [ ] Release assets / Devpost attachments contain no QNX image files. Owner: <WHO>

### 4.6(i): no published performance/benchmark results
- [ ] Repo text: `git grep -nEi '[0-9]+(\.[0-9]+)? ?(ns|us|µs|ms|msec|s|sec|seconds|hz|ops/s|mb/s|kb/s|iops)\b|latency|jitter|throughput|benchmark|wcet'` reviewed line by line. Regulatory quotes ("20 s at 10 Hz", "150 ms" trigger window) are allowed **only** when clearly quoted from the law, never as our measurement. Crash physics from the simulated event data (maximum delta-V −37.7 km/h at 110 ms after time zero) is allowed; commit, fsync, boot and reconstruction times are not. Owner: <WHO>
- [ ] Code/logging: demo, dashboard and log output print counts and PASS/FAIL/on-time/late only, no elapsed times. <PLACEHOLDER: file:function where the dashboard formats the real-time panel>. Owner: <WHO>
- [ ] Dashboard UI: no timing fields visible in the live page, screenshots or GIFs. Owner: <WHO>
- [ ] Video: every frame checked with sound off; `pidin`/`slog2info` timestamp columns cropped or blurred; no stopwatch overlays. Owner: <WHO>
- [ ] Devpost text, image alt text and captions searched for "ms", "µs", "latency", "faster", "x speedup": none. Owner: <WHO>
- [ ] CI logs (if public): test steps do not print durations, or CI runs are not linked. <PLACEHOLDER: check whether GitHub Actions shows step timings and whether that matters>. Owner: <WHO>

## E. Judging readiness (four equal criteria)

- [ ] Technological Implementation: Evidence table complete, links go to exact lines (permalinks with the commit SHA). Owner: <WHO>
- [ ] Design: end-to-end flow in `host/demo.sh` works first try from the README. Owner: <WHO>
- [ ] Potential Impact: regulation + SDV paragraph with sources (devpost.md). Owner: <WHO>
- [ ] Innovation: AI off the critical path + citation checker shown in the video. Owner: <WHO>
- [ ] judge-qa.md answers reviewed by whoever built each part. Owner: all

## F. Bonus (one project only: Amber)

- [ ] **Best Use of QNX-specific Technologies**: the devpost.md "QNX-specific technologies" section and Evidence table cover message passing (timer pulses, the `/dev/edr` resource manager with typed `devctl`), secpol (custom `edr` class, privilege drops, secure mode), QTD and pathtrust, SLM, slogger2 and qnx6. Check whether the form needs a tick box for it. <PLACEHOLDER: check the form on qnx.devpost.com>. Owner: <WHO>
- [ ] **Community Choice**: share the Devpost link with friends/classmates once submitted. Owner: all

## G. Final 30 minutes

- [ ] Open the Devpost page logged out: video plays, repo link opens, licence visible.
- [ ] Search the page for "PLACEHOLDER", "TODO" and "Untitled": 0 hits.
- [ ] Screenshot the submitted page for the team record.
