# amber-demo: voice-over script

Total 2:56.2 (176.2 s). 489 words of narration over 145 s of talking (about 203 words a minute).
Read each line inside its window. The video's silent version is `amber-demo-silent.mp4`.

## s01a  0:00.0 to 0:04.2

- On screen: Cold open: slow-motion rear-end impact (after the cut, no wait frames)
- Caption: The record must survive the crash
- Say from 0:00.1 to 0:02.7 (2.5 s, 12 words):

> When a car crashes, the power can cut out at any moment.

## s01b  0:04.2 to 0:08.2

- On screen: Amber flood, 'Sealed, signed and chained', block drops
- Caption: The record must survive the crash
- Say from 0:04.4 to 0:06.6 (2.2 s, 9 words):

> The crash record has to survive that. Here's how.

## s02  0:08.2 to 0:19.2

- On screen: Orbit of the parked car; header 'Running on QNX 8.0', 'Connected to the QNX target'
- Caption: Amber: a crash recorder on QNX 8.0
- Say from 0:08.3 to 0:18.3 (10.0 s, 32 words):

> This is Amber, a black box for cars. It records the core data of Part 563, the US crash recorder rule. And it's running live on QNX 8.0, in a virtual machine.

## s03a  0:19.2 to 0:30.4

- On screen: Terminal: uname -a (QNX 8.0.0 x86_64), pidin with 63f/edr_run_t and 10r/infot_t highlighted
- Caption: Priority 63 FIFO, own security type
- Say from 0:19.3 to 0:29.8 (10.4 s, 33 words):

> Why QNX? A crash recorder can't miss a deadline. On the QNX microkernel, the recorder runs FIFO at priority sixty-three, in its own security type, on the same core as a hostile app.

## s03b  0:30.4 to 0:39.4

- On screen: Terminal: ls /dev/edr, root lists records (5 events, 0 failures), infot_t gets Operation not permitted (src 8.76)
- Caption: /dev/edr: the policy says no
- Say from 0:30.5 to 0:38.5 (7.9 s, 26 words):

> Records live behind our own resource manager, slash dev slash E D R. The infotainment app asks for the list, and the security policy says no.

## s04a  0:39.4 to 0:46.9

- On screen: 3D hall: car at 100 km/h, tracking shots, arrows, instrument card
- Caption: 100 samples a second
- Say from 0:39.5 to 0:46.5 (7.0 s, 24 words):

> Let's drive. The simulated car streams a hundred samples a second over shared memory, and a kernel timer pulse wakes the recorder every tick.

## s04b  0:46.9 to 0:52.4

- On screen: Test programme + live traces, 'Nothing is kept unless there is a crash'
- Caption: Nothing written until a crash
- Say from 0:47.0 to 0:51.6 (4.5 s, 18 words):

> It keeps the twenty seconds the law asks for in locked memory, and writes nothing until a crash.

## s05  0:52.4 to 0:59.4

- On screen: Hard brake: nose dive, ABS, smoke; 8.0 note 'Not a crash: no record'
- Caption: Hard braking is not a crash
- Say from 0:52.5 to 0:57.9 (5.4 s, 20 words):

> Slam on the brakes? That's not a crash. The anti-lock system kicks in, the nose dives, and nothing gets recorded.

## s06a  0:59.4 to 1:05.8

- On screen: Tracking at ~90 km/h, long-lens approach with barrier, braking, late steer
- Caption: Frontal crash at highway speed
- Say from 0:59.5 to 1:04.4 (4.9 s, 17 words):

> Now the real thing. Ninety kilometers an hour, a barrier ahead. Hard braking, a swerve, too late.

## s06b  1:05.8 to 1:12.0

- On screen: High-speed side camera, 56.7 km/h impact, delta-V curve drawing
- Caption: Over the Part 563 trigger
- Say from 1:06.0 to 1:11.6 (5.6 s, 17 words):

> Impact at fifty-seven. The car loses thirty-eight kilometers an hour almost instantly. The law's trigger is eight.

## s06c  1:12.0 to 1:19.1

- On screen: Amber flood, 'Sealed, signed and chained', drop, note 'sealed within the 100 ms deadline ... locked' (19.86)
- Caption: Sealed within the 100 ms deadline
- Say from 1:12.2 to 1:17.9 (5.8 s, 17 words):

> Amber seals the pre-crash record within the hundred-millisecond deadline. Signed, and chained to every record before it.

## s06d  1:19.1 to 1:23.5

- On screen: Shelf close-up: phase-1 and full record, Locked, airbag badge
- Caption: Over airbag threshold: record locked
- Say from 1:19.2 to 1:22.8 (3.6 s, 14 words):

> It's past the airbag threshold, so the record is locked. It can't be overwritten.

## s07a  1:23.5 to 1:32.1

- On screen: Split screen: host terminal starts the plug-pull harness (output to /dev/null); dashboard: highway, frontal crash starts, VM killed, 'No signal from the vehicle' (src 14.35) Home-path error text (src 14.36-14.8) masked.
- Caption: Power cut, mid-crash
- Say from 1:23.8 to 1:30.2 (6.4 s, 22 words):

> Now the hard part. Mid-crash, we kill the whole virtual machine, like a battery cable ripped out. The dashboard loses the car.

## s07b  1:32.1 to 1:40.4

- On screen: Serial console after reboot: amber-verify checks /data/edr against the key in /system/etc/amber/pubkey; event_000006 pre+full PASS; ALL RECORDS VERIFIED; outcome: full intact; PASS; edr-recorder armed on QNX, priority 63
- Caption: Boot check after the cut: PASS
- Say from 1:32.2 to 1:40.0 (7.8 s, 24 words):

> Power's back. Before the recorder even starts, a custom boot check verifies every record against a key in the signed, read-only system image. Pass.

## s07c  1:40.4 to 1:46.0

- On screen: Dashboard shelf (cropped 2x): Record 6 at the trigger (sealed within the 100 ms deadline) + Record 6 full record, Locked, airbag
- Caption: Record 6: whole, and locked
- Say from 1:40.5 to 1:43.1 (2.5 s, 11 words):

> And there's the crash record, on the shelf. Whole, and locked.

## s08  1:46.0 to 1:54.2

- On screen: Stats card (README numbers strip; never say hardened)
- Caption: 110 power cuts, 0 corrupt records
- Say from 1:46.1 to 1:53.8 (7.7 s, 26 words):

> Our test campaigns cut the power a hundred and ten times, on the open image. Zero corrupt records, and ninety-four of ninety-four logged seals on time.

## s09a  1:54.2 to 2:04.7

- On screen: Tamper wall, all 11 tiles Denied, summary 153 of 153
- Caption: 153 of 153 tamper attempts denied
- Say from 1:54.3 to 2:03.2 (8.8 s, 28 words):

> That infotainment app is our attacker. It tries to delete records, steal the signing key, replace the recorder, kill it. A hundred fifty-three tries, eleven kinds. All denied.

## s09b  2:04.7 to 2:07.5

- On screen: Terminal: id shows uid=0(root); edr-ctl erase 1 -> Operation not permitted (src 4.15)
- Caption: Even root can't erase
- Say from 2:04.8 to 2:06.4 (1.5 s, 6 words):

> Even root can't erase a record.

## s09b2  2:07.5 to 2:10.6

- On screen: Terminal: slog2info line DENIED erase 1: no edr:erase ... user_root_t (src 8.74)
- Caption: Even root can't erase
- Say from 2:07.6 to 2:09.6 (1.9 s, 7 words):

> The log says why: no erase permission.

## s09c  2:10.6 to 2:21.2

- On screen: Policy excerpt: class edr {read export erase}, derive_type, infot_t, root read/export, edrmaint_t erase
- Caption: Our own QNX policy class: edr
- Say from 2:10.8 to 2:20.5 (9.7 s, 30 words):

> That's our own class in the QNX security policy: read, export, erase. The recorder drops its own rights at start. Root gets read and export, and only maintenance can erase.

## s10a  2:20.9 to 2:29.2

- On screen: Click full record; sheet: 'Signature and hash chain verified', facts, charts
- Caption: Verified first, then the facts
- Say from 2:21.0 to 2:28.8 (7.8 s, 25 words):

> Now the investigator's side, on an earlier frontal crash. The signature and the hash chain are checked first. Then the facts: speed, braking, steering, seatbelt.

## s10b  2:29.2 to 2:36.2

- On screen: Reconstruction with F-tags, hover F2 (21.8)
- Caption: Local AI, every sentence cited
- Say from 2:29.3 to 2:35.9 (6.5 s, 21 words):

> Then a small AI model, running offline on the investigator's computer, explains what happened. Every sentence has to cite the record.

## s10c  2:36.2 to 2:41.4

- On screen: 'Removed by the checker (1)' with the struck sentence and its reason
- Say from 2:36.4 to 2:39.4 (3.0 s, 13 words):

> And a checker strikes anything the data doesn't back up. Like this one.

## s10d  2:41.4 to 2:46.4

- On screen: Printable EDR report, Part 563 header, key pinned: Yes
- Caption: A Part 563 report
- Say from 2:41.6 to 2:44.8 (3.3 s, 12 words):

> It all prints as a Part 563 report for the case file.

## s11  2:46.4 to 2:56.2

- On screen: End card
- Caption: github.com/luvudeshi/amber-qnx
- Say from 2:46.6 to 2:54.5 (7.9 s, 25 words):

> Crash records end up as evidence, for investigators, courts and insurers. They have to be right, even when the power dies. That's Amber, on QNX.

## Read-through

**0:00.1** When a car crashes, the power can cut out at any moment.

**0:04.4** The crash record has to survive that. Here's how.

**0:08.3** This is Amber, a black box for cars. It records the core data of Part 563, the US crash recorder rule. And it's running live on QNX 8.0, in a virtual machine.

**0:19.3** Why QNX? A crash recorder can't miss a deadline. On the QNX microkernel, the recorder runs FIFO at priority sixty-three, in its own security type, on the same core as a hostile app.

**0:30.5** Records live behind our own resource manager, slash dev slash E D R. The infotainment app asks for the list, and the security policy says no.

**0:39.5** Let's drive. The simulated car streams a hundred samples a second over shared memory, and a kernel timer pulse wakes the recorder every tick.

**0:47.0** It keeps the twenty seconds the law asks for in locked memory, and writes nothing until a crash.

**0:52.5** Slam on the brakes? That's not a crash. The anti-lock system kicks in, the nose dives, and nothing gets recorded.

**0:59.5** Now the real thing. Ninety kilometers an hour, a barrier ahead. Hard braking, a swerve, too late.

**1:06.0** Impact at fifty-seven. The car loses thirty-eight kilometers an hour almost instantly. The law's trigger is eight.

**1:12.2** Amber seals the pre-crash record within the hundred-millisecond deadline. Signed, and chained to every record before it.

**1:19.2** It's past the airbag threshold, so the record is locked. It can't be overwritten.

**1:23.8** Now the hard part. Mid-crash, we kill the whole virtual machine, like a battery cable ripped out. The dashboard loses the car.

**1:32.2** Power's back. Before the recorder even starts, a custom boot check verifies every record against a key in the signed, read-only system image. Pass.

**1:40.5** And there's the crash record, on the shelf. Whole, and locked.

**1:46.1** Our test campaigns cut the power a hundred and ten times, on the open image. Zero corrupt records, and ninety-four of ninety-four logged seals on time.

**1:54.3** That infotainment app is our attacker. It tries to delete records, steal the signing key, replace the recorder, kill it. A hundred fifty-three tries, eleven kinds. All denied.

**2:04.8** Even root can't erase a record.

**2:07.6** The log says why: no erase permission.

**2:10.8** That's our own class in the QNX security policy: read, export, erase. The recorder drops its own rights at start. Root gets read and export, and only maintenance can erase.

**2:21.0** Now the investigator's side, on an earlier frontal crash. The signature and the hash chain are checked first. Then the facts: speed, braking, steering, seatbelt.

**2:29.3** Then a small AI model, running offline on the investigator's computer, explains what happened. Every sentence has to cite the record.

**2:36.4** And a checker strikes anything the data doesn't back up. Like this one.

**2:41.6** It all prints as a Part 563 report for the case file.

**2:46.6** Crash records end up as evidence, for investigators, courts and insurers. They have to be right, even when the power dies. That's Amber, on QNX.
