# Judge Q&A prep: Amber

Judges are QNX engineering and devrel staff (VP Eng Middleware, product, open source, developer ecosystem, systems software, devrel). They read code and docs. Answers must match the repo; fill every `<PLACEHOLDER>` and never quote a timing (licence 4.6(i)).

---

**1. "qnx6 is already power-safe. What does your two-phase commit add?"**
qnx6 protects the *filesystem's* consistency: after a cut you get the last committed snapshot. It does not know whether *our record* was complete. The two-phase commit (pre-record, then full record, then seal) plus the hash chain makes the *record-level* outcome explicit. After any cut, every event is either a complete signed record, a verifiable pre-record, or absent, never half a record that looks valid. `sync=mandatory` means our flush calls actually commit. Code: <PLACEHOLDER: file:function for write/flush/seal>.

**2. "How did you cut power, and how do you know QEMU models a real power loss?"**
<PLACEHOLDER: mechanism, e.g. killing the QEMU process with SIGKILL / `quit` on the monitor, at random points during writes, scripted in host/...>. Killing QEMU drops anything not yet written to the backing image, which is close to a power loss for the guest. It does not model a disk's internal volatile cache or a torn sector write, so on real hardware we would also need storage that honours flushes (power-loss-protected eMMC/UFS) and a hardware cut rig. Result so far: <PLACEHOLDER: N> cuts, <PLACEHOLDER: 0> corrupt. We report this as a test result, not a proof.

**3. "Why not just use Linux? What does QNX give you here?"**
Three things we use directly: (a) real-time priority scheduling with CPU pinning, so the recorder isn't starved by other software on the same ECU; (b) `secpol`, so isolation is OS policy (the rogue process is denied by the kernel/process manager, not by our code); (c) the qnx6 power-safe filesystem. Plus the microkernel model: drivers and services run as separate processes, so a crash in a non-safety component doesn't take the recorder down. QNX already ships in vehicles and is certified for safety use, which a production EDR would need.

**4. "Show me the secpol policy. What exactly is the rogue process denied, and what stops it from just running as root?"**
Policy: <PLACEHOLDER: path + the `edr` type rules>. The decoy is denied <PLACEHOLDER: open/read/write on the evidence store, `kill`/signal to the recorder, ...>; output: <PLACEHOLDER: log line>. On root: <PLACEHOLDER: honest status. If the hardened image (secure secpol, privilege drop, signed read-only /system) landed, explain it; if not, say the demo image is not hardened against a root attacker and that this is the next step>. Even then, the signed chain makes offline tampering detectable.

**5. "Where does the signing key live? If the attacker has the device, can't they re-sign a forged chain?"**
The verifier pins the public key, so only records signed by the device key verify. Private key storage: <PLACEHOLDER: where it is in the demo, e.g. file readable only by type `edr`>. Honest limit: an attacker with full control of the device and its private key could forge *future* records. Production would keep the key in an HSM/TPM/secure element, so it can't be exported. Records already sealed and exported, or anchored externally, can't be rewritten without breaking the chain. <PLACEHOLDER: whether you anchor the chain head anywhere>.

**6. "How close is this to 49 CFR Part 563?"**
Part 563 sets a trigger threshold (longitudinal delta-V ≥ 8 km/h within 150 ms), the Table I required data elements, locking of airbag-deployment events against overwrite, and survivability in FMVSS 208/214 crash tests. NHTSA's 2024 rule (phased in from Sept 2028 by the May 2026 rule) extends pre-crash data to 20 s at 10 Hz. Amber implements: <PLACEHOLDER: which elements, trigger logic, locking behaviour, buffer length, from WS3 "Part 563 realism">. Not implemented: <PLACEHOLDER>. Physical crash survivability is a hardware matter and out of scope for a QEMU demo.

**7. "You claim real-time behaviour but publish no numbers. How do we know it meets deadlines?"**
The QNX licence (4.6(i)) doesn't allow us to publish performance results, so we report what a safety case actually needs: deadline outcomes as counts. Over <PLACEHOLDER: n> periods: on time <PLACEHOLDER>, late <PLACEHOLDER>, missed <PLACEHOLDER>. A negative control (<PLACEHOLDER: e.g. a deliberately overloaded or de-prioritised run>) produces late > 0, which shows the counter can detect lateness. Code: <PLACEHOLDER: file:function>. Judges can rerun it with <PLACEHOLDER: command>.

**8. "Why is there an LLM in a safety product?"**
It isn't in the safety path. The recorder, commit, signing and verification are deterministic C on QNX. The AI reader runs on the host, after the record is sealed, and only produces an investigator summary. A citation checker rejects any sentence not backed by a field in the signed record, so the output can be traced to evidence. This matches QNX's "deterministic physical AI" direction: AI next to the real-time loop, not inside it. <PLACEHOLDER: model/API used, and what happens offline>.

**9. "What breaks first in a real vehicle, and what would you build next?"**
Honest gaps: real storage and power-cut hardware testing; key storage in a secure element; the full Part 563 element set and 20 s buffer; wired-only retrieval (EU 2022/545 forbids wireless readout of EDR data) and a commercially available retrieval tool (§563.12); a hardened image by default. Next QNX-native steps: expose the recorder as a resource manager (`/dev/edr`) with message-passing receipts, add a watchdog restart, and use adaptive partitioning so a CPU hog can't starve it.

**10. "How did a three-person team plus AI agents build this, and how do we reproduce it?"**
One public repo, one coordination issue, one claimed issue per workstream, each agent touching only its issue's files, no force-pushes, reserved ports on a shared QEMU VM. Reproduce: install QNX SDP 8.0 (free non-commercial licence), follow <PLACEHOLDER: README section> to build the x86_64 QEMU image, then run `host/demo.sh`. We don't ship any SDP headers or binaries (licence 4.6(g)), so judges build with their own SDP. <PLACEHOLDER: CI/sanitizers/fuzz status from WS2 if landed>.

---

### Short answers to likely follow-ups
- *"Did you use message passing / resource managers?"* <PLACEHOLDER: yes, where; or "not yet, it's next">.
- *"Hardware?"* QEMU x86_64 only <PLACEHOLDER: unless a board run happens>.
- *"Licence?"* <PLACEHOLDER: repo licence>; monocypher is <PLACEHOLDER: its licence, check the bundled LICENCE file>.
- *"Is any of this from before the hackathon?"* <PLACEHOLDER: honest answer per the rules on pre-existing work>.
