# amber-demo: voice-over script

Total 2:59.1 (179.1 s). 515 words of narration over 148 s of talking (about 209 words a minute).
Read each line inside its window. The video's silent version is `amber-demo-silent.mp4`.

## s01a  0:00.0 to 0:04.3

- On screen: Cold open: slow-motion rear-end impact (after the cut, no wait frames)
- Caption: The record must survive the crash
- Say from 0:00.1 to 0:03.9 (3.8 s, 16 words):

> So here's the problem. When a car crashes, the power can cut out at any moment.

## s01b  0:04.3 to 0:08.3

- On screen: Amber flood, 'Sealed, signed and chained', block drops
- Caption: The record must survive the crash
- Say from 0:04.4 to 0:07.2 (2.7 s, 13 words):

> And the crash data still has to be saved. That's what we built.

## s02  0:08.3 to 0:19.3

- On screen: Orbit of the parked car; header 'Running on QNX 8.0', 'Connected to the QNX target'
- Caption: Amber: a crash recorder on QNX 8.0
- Say from 0:08.4 to 0:17.9 (9.4 s, 29 words):

> This is Amber, a black box for cars, the crash recorder US law asks for in Part 563. It's running for real on QNX 8.0, inside a virtual machine.

## s03a  0:19.3 to 0:30.5

- On screen: Terminal: uname -a (QNX 8.0.0 x86_64), pidin with 63f/edr_run_t and 10r/infot_t highlighted
- Caption: Priority 63 FIFO, own security type
- Say from 0:19.4 to 0:28.5 (9.1 s, 30 words):

> We picked QNX because a crash recorder can't miss a deadline. The recorder runs at real-time priority 63, with its own security type, next to an app we don't trust.

## s03b  0:30.5 to 0:39.5

- On screen: Terminal: ls /dev/edr, root lists records (5 events, 0 failures), infot_t gets Operation not permitted (src 8.76)
- Caption: /dev/edr: the policy says no
- Say from 0:30.6 to 0:38.8 (8.2 s, 24 words):

> The records sit behind our own resource manager, /dev/edr. So when the infotainment app asks to see them, the security policy just says no.

## s04a  0:39.5 to 0:50.4

- On screen: 3D hall: car at 100 km/h, tracking shots, arrows, instrument card
- Caption: 100 samples a second
- Say from 0:39.6 to 0:50.0 (10.4 s, 32 words):

> Let's go for a drive. The car's sensors, like speed, acceleration, steering, brakes and the seatbelt, report 100 times a second, and a QNX timer pulse wakes the recorder for each reading.

## s04b  0:50.4 to 0:57.2

- On screen: Test programme + live traces, 'Nothing is kept unless there is a crash'
- Caption: Nothing written until a crash
- Say from 0:50.5 to 0:56.8 (6.3 s, 28 words):

> It keeps the last 20 seconds of all that in memory, which is what the law asks for, and only writes it down when there's a real crash.

## s05  0:57.2 to 1:04.2

- On screen: Hard brake: nose dive, ABS, smoke; 8.0 note 'Not a crash: no record'
- Caption: Hard braking is not a crash
- Say from 0:57.3 to 1:02.9 (5.6 s, 21 words):

> Slamming the brakes isn't a crash. You can see the anti-lock brakes working and the nose dipping, but nothing gets recorded.

## s06a  1:04.2 to 1:10.6

- On screen: Tracking at ~90 km/h, long-lens approach with barrier, braking, late steer
- Caption: Frontal crash at highway speed
- Say from 1:04.3 to 1:09.9 (5.6 s, 19 words):

> Now a real one. We're doing 90 km/h toward a barrier, braking hard and swerving, but it's too late.

## s06b  1:10.6 to 1:16.8

- On screen: High-speed side camera, 56.7 km/h impact, delta-V curve drawing
- Caption: Over the Part 563 trigger
- Say from 1:10.7 to 1:16.2 (5.5 s, 19 words):

> We hit at about 57, and the speed drops by 38 almost instantly. The legal trigger is just 8.

## s06c  1:16.8 to 1:23.9

- On screen: Amber flood, 'Sealed, signed and chained', drop, note 'sealed within the 100 ms deadline ... locked' (19.86)
- Caption: Sealed within the 100 ms deadline
- Say from 1:16.9 to 1:22.9 (6.0 s, 20 words):

> Amber saves the pre-crash record within the 100 ms deadline, signs it, and links it to every record before it.

## s06d  1:23.9 to 1:28.3

- On screen: Shelf close-up: phase-1 and full record, Locked, airbag badge
- Caption: Over airbag threshold: record locked
- Say from 1:24.0 to 1:27.8 (3.8 s, 15 words):

> This one's over the airbag threshold, so the record gets locked and can't be overwritten.

## s07a  1:28.3 to 1:36.9

- On screen: Split screen: host terminal starts the plug-pull harness (output to /dev/null); dashboard: highway, frontal crash starts, VM killed, 'No signal from the vehicle' (src 14.35) Home-path error text (src 14.36-14.8) masked.
- Caption: Power cut, mid-crash
- Say from 1:28.6 to 1:35.3 (6.7 s, 24 words):

> Now the tough test. Mid-crash, we kill the whole virtual machine, kind of like yanking the battery cable, and the dashboard loses the car.

## s07b  1:36.9 to 1:44.9

- On screen: Serial console after reboot: amber-verify checks /data/edr against the key in /system/etc/amber/pubkey; event_000006 pre+full PASS; ALL RECORDS VERIFIED; outcome: full intact; PASS; edr-recorder armed on QNX, priority 63
- Caption: Boot check after the cut: PASS
- Say from 1:37.0 to 1:43.4 (6.4 s, 21 words):

> When power comes back, a boot check verifies every record against a key in the signed, read-only system image. It passes.

## s07c  1:44.9 to 1:50.5

- On screen: Dashboard shelf (cropped 2x): Record 6 at the trigger (sealed within the 100 ms deadline) + Record 6 full record, Locked, airbag
- Caption: Record 6: whole, and locked
- Say from 1:45.0 to 1:47.6 (2.6 s, 13 words):

> And the crash record is right there on the shelf, whole and locked.

## s08  1:50.5 to 1:58.7

- On screen: Stats card (README numbers strip; never say hardened)
- Caption: 110 power cuts, 0 corrupt records
- Say from 1:50.6 to 1:57.7 (7.1 s, 22 words):

> We did this 110 times across four campaigns on the open image. Zero corrupt records, and all 94 logged seals on time.

## s09a  1:58.7 to 2:09.2

- On screen: Tamper wall, all 11 tiles Denied, summary 153 of 153
- Caption: 153 of 153 tamper attempts denied
- Say from 1:58.8 to 2:07.6 (8.8 s, 28 words):

> That infotainment app is our attacker. It tries to delete records, steal the signing key, swap the recorder, or kill it. 153 attempts, and every one was denied.

## s09b  2:09.2 to 2:12.0

- On screen: Terminal: id shows uid=0(root); edr-ctl erase 1 -> Operation not permitted (src 4.15)
- Caption: Even root can't erase
- Say from 2:09.3 to 2:10.9 (1.5 s, 6 words):

> Even root can't erase a record.

## s09b2  2:12.0 to 2:15.1

- On screen: Terminal: slog2info line DENIED erase 1: no edr:erase ... user_root_t (src 8.74)
- Caption: Even root can't erase
- Say from 2:12.1 to 2:13.3 (1.2 s, 6 words):

> And the log tells you why.

## s09c  2:15.1 to 2:24.8

- On screen: Policy excerpt: class edr {read export erase}, derive_type, infot_t, root read/export, edrmaint_t erase
- Caption: Our own QNX policy class: edr
- Say from 2:15.2 to 2:24.1 (8.9 s, 29 words):

> We added our own class to the QNX security policy. The recorder drops its extra rights at startup, root can only read and export, and only maintenance can erase.

## s10a  2:24.5 to 2:32.1

- On screen: Click full record; sheet: 'Signature and hash chain verified', facts, charts
- Caption: Verified first, then the facts
- Say from 2:24.6 to 2:31.2 (6.6 s, 21 words):

> Now the investigator's side. The signature and hash chain get checked first, then you get the facts: speed, braking, steering, seatbelt.

## s10b  2:32.1 to 2:39.1

- On screen: Reconstruction with F-tags, hover F2 (21.8)
- Caption: Local AI, every sentence cited
- Say from 2:32.2 to 2:38.7 (6.4 s, 23 words):

> Then a small AI model, running right on the investigator's computer, writes up what happened, and every sentence has to cite the record.

## s10c  2:39.1 to 2:44.3

- On screen: 'Removed by the checker (1)' with the struck sentence and its reason
- Say from 2:39.2 to 2:42.7 (3.5 s, 16 words):

> If the data doesn't back up a sentence, a checker strikes it out, like this one.

## s10d  2:44.3 to 2:49.3

- On screen: Printable EDR report, Part 563 header, key pinned: Yes
- Caption: A Part 563 report
- Say from 2:44.4 to 2:47.8 (3.3 s, 13 words):

> And it all prints as a Part 563 report for the case file.

## s11  2:49.3 to 2:59.1

- On screen: End card
- Caption: github.com/luvudeshi/amber-qnx
- Say from 2:49.4 to 2:57.7 (8.3 s, 27 words):

> Crash records end up as evidence for investigators, courts and insurers, so they have to be right, even when the power dies. That's Amber, running on QNX.

## Read-through

**0:00.1** So here's the problem. When a car crashes, the power can cut out at any moment.

**0:04.4** And the crash data still has to be saved. That's what we built.

**0:08.4** This is Amber, a black box for cars, the crash recorder US law asks for in Part 563. It's running for real on QNX 8.0, inside a virtual machine.

**0:19.4** We picked QNX because a crash recorder can't miss a deadline. The recorder runs at real-time priority 63, with its own security type, next to an app we don't trust.

**0:30.6** The records sit behind our own resource manager, /dev/edr. So when the infotainment app asks to see them, the security policy just says no.

**0:39.6** Let's go for a drive. The car's sensors, like speed, acceleration, steering, brakes and the seatbelt, report 100 times a second, and a QNX timer pulse wakes the recorder for each reading.

**0:50.5** It keeps the last 20 seconds of all that in memory, which is what the law asks for, and only writes it down when there's a real crash.

**0:57.3** Slamming the brakes isn't a crash. You can see the anti-lock brakes working and the nose dipping, but nothing gets recorded.

**1:04.3** Now a real one. We're doing 90 km/h toward a barrier, braking hard and swerving, but it's too late.

**1:10.7** We hit at about 57, and the speed drops by 38 almost instantly. The legal trigger is just 8.

**1:16.9** Amber saves the pre-crash record within the 100 ms deadline, signs it, and links it to every record before it.

**1:24.0** This one's over the airbag threshold, so the record gets locked and can't be overwritten.

**1:28.6** Now the tough test. Mid-crash, we kill the whole virtual machine, kind of like yanking the battery cable, and the dashboard loses the car.

**1:37.0** When power comes back, a boot check verifies every record against a key in the signed, read-only system image. It passes.

**1:45.0** And the crash record is right there on the shelf, whole and locked.

**1:50.6** We did this 110 times across four campaigns on the open image. Zero corrupt records, and all 94 logged seals on time.

**1:58.8** That infotainment app is our attacker. It tries to delete records, steal the signing key, swap the recorder, or kill it. 153 attempts, and every one was denied.

**2:09.3** Even root can't erase a record.

**2:12.1** And the log tells you why.

**2:15.2** We added our own class to the QNX security policy. The recorder drops its extra rights at startup, root can only read and export, and only maintenance can erase.

**2:24.6** Now the investigator's side. The signature and hash chain get checked first, then you get the facts: speed, braking, steering, seatbelt.

**2:32.2** Then a small AI model, running right on the investigator's computer, writes up what happened, and every sentence has to cite the record.

**2:39.2** If the data doesn't back up a sentence, a checker strikes it out, like this one.

**2:44.4** And it all prints as a Part 563 report for the case file.

**2:49.4** Crash records end up as evidence for investigators, courts and insurers, so they have to be right, even when the power dies. That's Amber, running on QNX.
