/*
 * Amber - edr-recorder: the hard real-time crash recorder.
 *
 * Runs at the highest priority (SCHED_FIFO 63 by default) with all memory
 * locked (mlockall), woken every 10 ms by a QNX timer pulse. Each tick it
 * drains new samples from the vehicle bus into the recorder state machine.
 * Phase 1 is sealed at the trigger and must hit the disk within
 * EDR_PHASE1_DEADLINE_MS. Phase 2 is sealed only if the 250 ms pulse finishes.
 *
 * The recorder does no networking and allocates no memory of its own in its
 * loop: the rings and the record are static, and the commit.log line is
 * written with open/write from a stack buffer.
 *
 * Every tick is accounted against its due time (plat_ticker_wait): on time,
 * late (the recorder was waiting but did not get the CPU within a period) or
 * missed (it came due while the recorder was still busy committing). The
 * counts go to the bus (ticks_total, ticks_late, ticks_missed), the telemetry
 * and commit.log.
 *
 * Usage: edr-recorder [-d dir] [-P priority]
 *   -P sets the loop's SCHED_FIFO priority and the timer pulse's priority
 *      (default 63). Run it below a CPU hog only as a negative control.
 *
 * Privilege drop (QNX): once memory is locked, the key is loaded and the
 * ticker runs, the recorder moves itself to its derived secpol type
 * (derive_type edr_t run edr_run_t: no mem_lock, nothing but nonroot). It
 * also asks procnto to deny and lock the abilities it never needs again;
 * that request only matters on an image without a policy, because a secpol
 * type's abilities are already locked by the policy.
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>
#ifdef __QNX__
#include <secpol/secpol.h>
#include <sys/procmgr.h>
#endif

#include "edr_store.h"
#include "platform.h"
#include "recorder.h"
#include "vehicle_bus.h"

static recorder_t rec;
static edr_sample_t batch[64];

/*
 * Ignition cycle (a Part 563 data element): counted once per boot, not once per
 * process start, so an SLM restart of the recorder keeps the current cycle.
 * The per-boot marker lives in RAM (/dev/shmem on QNX), so it is gone after a
 * power cycle. A marker that is not ours (another user pre-created it in the
 * shared directory) is ignored, and the cycle is counted as new.
 */
#ifdef __QNX__
#define BOOT_MARKER_DIR "/dev/shmem"
#else
#define BOOT_MARKER_DIR "/tmp"
#endif
#ifndef O_NOFOLLOW
#define O_NOFOLLOW 0
#endif

static int marker_is_ours(const char *m)
{
    struct stat st;
    if (lstat(m, &st) != 0 || S_ISLNK(st.st_mode))
        return 0;
    int fd = open(m, O_RDONLY | O_NOFOLLOW);
    if (fd < 0)
        return 0;
    int ok = fstat(fd, &st) == 0 && st.st_uid == geteuid() && !S_ISDIR(st.st_mode);
    close(fd);
    return ok;
}

static uint32_t ignition_cycle(const char *dir, int *same_boot)
{
    char path[512], marker[256], buf[16];
    uint32_t h = 2166136261u;                      /* FNV-1a of the store path */
    for (const char *p = dir; *p; p++)
        h = (h ^ (uint8_t)*p) * 16777619u;
    snprintf(marker, sizeof marker, BOOT_MARKER_DIR "/amber_ign_%u_%08x",
             (unsigned)geteuid(), (unsigned)h);
    snprintf(path, sizeof path, "%s/ignition", dir);

    unsigned v = 0;
    int fd = open(path, O_RDONLY);
    if (fd >= 0) {
        ssize_t n = read(fd, buf, sizeof buf - 1);
        buf[n > 0 ? n : 0] = 0;
        if (sscanf(buf, "%u", &v) != 1)
            v = 0;
        close(fd);
    }
    *same_boot = v > 0 && marker_is_ours(marker);
    if (*same_boot)
        return v;                                  /* restarted within this boot */

    v++;
    /* all-or-nothing (tmp, fsync, rename, fsync the directory): a power cut
     * leaves the old count or the new one, never an empty file that would
     * restart the count at 1 */
    int len = snprintf(buf, sizeof buf, "%u\n", v);
    int wrc = edr_store_write_replace(dir, "ignition", buf, (size_t)len);
    if (wrc != 0)
        fprintf(stderr, "edr-recorder: cannot write %s: %s\n", path, strerror(-wrc));
    unlink(marker);                                /* fails for a foreign one */
    fd = open(marker, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0600);
    if (fd >= 0)
        close(fd);
    else
        fprintf(stderr, "edr-recorder: boot marker %s: %s\n", marker, strerror(errno));
    return v;
}

static void log_commit(const char *dir, uint32_t seq, int phase, uint32_t us,
                       int on_time, int rc, const rec_status_t *st)
{
    /* Human log; the evidence is the record itself. Synced after the commit
     * (outside the deadline clock) so a power cut right after a record does not
     * lose its line, which the plug-pull scorer reads. */
    /* open/write from a stack buffer, not stdio: no FILE is allocated */
    char path[512], line[256];
    snprintf(path, sizeof path, "%s/commit.log", dir);
    const char *result = rc ? "FAILED" : phase == EDR_PHASE_PRE
        ? (on_time ? "ON_TIME" : "LATE") : "OK";
    int n = snprintf(line, sizeof line,
                     "seq=%u phase=%s commit_us=%u deadline_ms=%u result=%s\n",
                     seq, phase == EDR_PHASE_PRE ? "pre" : "full", us,
                     EDR_PHASE1_DEADLINE_MS, result);
    if (n <= 0 || (size_t)n >= sizeof line)
        return;
    /* the tick counts at this commit, on their own line so the line above
     * keeps the format host/plug-pull/score.py parses */
    int m = snprintf(line + n, sizeof line - (size_t)n,
                     "seq=%u ticks_total=%u ticks_late=%u ticks_missed=%u\n",
                     seq, st->ticks_total, st->ticks_late, st->ticks_missed);
    if (m <= 0 || (size_t)m >= sizeof line - (size_t)n)
        return;
    n += m;
    int fd = open(path, O_WRONLY | O_CREAT | O_APPEND, 0666);
    if (fd < 0)
        return;
    if (write(fd, line, (size_t)n) == (ssize_t)n)
        fsync(fd);
    close(fd);
}

#ifdef __QNX__
/* Set-up is done: leave edr_t for edr_run_t, then deny and lock what the
 * loop never needs (mem_lock included: the memory is already locked). */
static void drop_privileges(void)
{
    /* the policy (if any) is /proc/boot/secpol.bin; under secpolgenerate
     * (open/develop images) libsecpol finds it on its own */
    if (!secpol_open(NULL, SECPOL_USE_AS_DEFAULT) && errno != EBUSY)
        fprintf(stderr, "edr-recorder: no security policy file (%s)\n", strerror(errno));
    const char *from = secpol_get_type_name(NULL, secpol_type_id());
    char from_name[48];
    snprintf(from_name, sizeof from_name, "%s", from ? from : "-");
    int transitioned = secpol_transition_type(NULL, NULL, 0) == 0;
    int terr = errno;
    static const unsigned ids[] = {
        PROCMGR_AID_MEM_LOCK, PROCMGR_AID_PATHSPACE, PROCMGR_AID_SPAWN,
        PROCMGR_AID_FORK, PROCMGR_AID_SETUID, PROCMGR_AID_SETGID,
        PROCMGR_AID_SPAWN_SETUID, PROCMGR_AID_SPAWN_SETGID, PROCMGR_AID_MEM_PHYS,
        PROCMGR_AID_IO, PROCMGR_AID_INTERRUPT, PROCMGR_AID_REBOOT,
        PROCMGR_AID_CLOCKSET, PROCMGR_AID_SETTYPEID, PROCMGR_AID_MAC_POLICY,
        PROCMGR_AID_SIGNAL,
    };
    unsigned bad = 0, n = (unsigned)(sizeof ids / sizeof ids[0]);
    for (unsigned i = 0; i < n; i++)
        if (procmgr_ability(0, PROCMGR_ADN_ROOT | PROCMGR_ADN_NONROOT | PROCMGR_AOP_DENY |
                               PROCMGR_AOP_LOCK | ids[i], PROCMGR_AID_EOL) != EOK)
            bad++;
    const char *to = secpol_get_type_name(NULL, secpol_type_id());
    /* Under a policy the type's abilities are already locked, and procnto
     * ignores requests to change a locked ability (procnto -bl, the default),
     * so the requests above matter only without one. pidin ... abilities
     * shows the result. */
    if (transitioned)
        fprintf(stderr, "edr-recorder: privileges dropped: type %s -> %s; asked procnto to "
                "deny and lock %u abilities (%u refused)\n", from_name, to ? to : "-", n, bad);
    else
        fprintf(stderr, "edr-recorder: no secpol type transition (%s); asked procnto to deny "
                "and lock %u abilities (%u refused)\n", strerror(terr), n, bad);
}
#endif

int main(int argc, char **argv)
{
    const char *dir = "/data/edr";
    int prio = 63, opt;
    while ((opt = getopt(argc, argv, "d:P:")) != -1) {
        switch (opt) {
        case 'd': dir = optarg; break;
        case 'P': prio = atoi(optarg); break;
        default:
            fprintf(stderr, "usage: %s [-d dir] [-P priority]\n", argv[0]);
            return 2;
        }
    }
    /* records, the public key and ignition end up 0440, commit.log 0640:
     * group edr (edr-mgr) may read, nobody but the recorder may write */
    umask(027);
    mkdir(dir, 0750);

    int rc = plat_rt_setup(prio, 1);
    if (rc != 0)
        fprintf(stderr, "edr-recorder: rt setup: %s\n", strerror(-rc));

    int removed = edr_store_cleanup_tmp(dir);
    if (removed)
        fprintf(stderr, "edr-recorder: removed %d interrupted commit(s)\n", removed);

    int same_boot = 0;
    uint32_t cycle = ignition_cycle(dir, &same_boot);
    rc = recorder_open(&rec, dir, cycle);
    if (rc != 0) {
        fprintf(stderr, "edr-recorder: open %s: %s\n", dir, strerror(-rc));
        return 1;
    }
    /* keep space for EDR_RESERVE_RECORDS files even if the partition fills up */
    rc = edr_store_reserve(dir, EDR_RESERVE_RECORDS);
    if (rc != 0)
        fprintf(stderr, "edr-recorder: space reserve: %s (have %lld bytes)\n", strerror(-rc),
                (long long)edr_store_reserve_bytes(dir));

    vehicle_bus_t *bus;
    while (!(bus = vbus_open(0)))
        usleep(100000);                        /* wait for vehicle-sim */

    uint32_t next = __atomic_load_n(&bus->write_idx, __ATOMIC_ACQUIRE);

    plat_ticker_t tk;
    rc = plat_ticker_start(&tk, AMBER_SAMPLE_MS, prio);
    if (rc != 0) {
        fprintf(stderr, "edr-recorder: ticker: %s\n", strerror(-rc));
        return 1;
    }
#ifdef __QNX__
    drop_privileges();
#endif
    fprintf(stderr, "edr-recorder: armed on %s, priority %d, dir %s, next seq %u, "
            "ignition cycle %u%s\n", plat_name(), prio, dir, rec.next_seq, rec.ignition_cycle,
            same_boot ? " (restarted in the same boot)" : "");

    for (;;) {
        plat_ticker_wait(&tk);
        rec.st.ticks_total  = (uint32_t)tk.stats.total;
        rec.st.ticks_late   = (uint32_t)tk.stats.late;
        rec.st.ticks_missed = (uint32_t)tk.stats.missed;
        uint32_t overrun = 0;
        int n = vbus_read_new(bus, &next, batch, 64, &overrun);
        rec.st.samples_overrun += overrun;

        for (int i = 0; i < n; i++) {
            int phase = recorder_feed(&rec, &batch[i]);
            if (!phase)
                continue;
            if (phase == EDR_PHASE_PRE)
                fprintf(stderr, "CRASH_START seq=%u\n", rec.rec.seq);
            rec.st.state = REC_STATE_COMMITTING;
            vbus_rec_store(bus, &rec.st);
            /* Phase 1: clock started in the feed, before the ring freeze.
             * Phase 2: only the commit call itself. */
            uint64_t t_commit = plat_now_ns();
            int crc = recorder_commit(&rec);
            uint64_t t1 = plat_now_ns();
            uint32_t us = phase == EDR_PHASE_PRE
                ? (uint32_t)((t1 - rec.phase1_t0_ns) / 1000u)
                : (uint32_t)((t1 - t_commit) / 1000u);
            int on_time = crc == 0 && phase == EDR_PHASE_PRE &&
                          us <= (uint32_t)EDR_PHASE1_DEADLINE_MS * 1000u;
            if (crc == 0 && phase == EDR_PHASE_PRE) {
                if (on_time) rec.st.commits_on_time++;
                else         rec.st.commits_late++;
            }
            rec.st.last_commit_us = us;
            fprintf(stderr, "edr-recorder: record %u %s %s, max dV %.1f km/h%s, commit %s\n",
                    rec.rec.seq, phase == EDR_PHASE_PRE ? "pre" : "full",
                    crc ? "FAILED" : "committed", rec.rec.max_dv_kmh,
                    (rec.rec.flags & EDR_FLAG_LOCKED) ? " (locked)" : "",
                    crc ? strerror(-crc) : phase == EDR_PHASE_PRE
                        ? (on_time ? "within deadline" : "LATE") : "ok");
            log_commit(dir, rec.rec.seq, phase, us, on_time, crc, &rec.st);
            if (crc == 0 && phase == EDR_PHASE_FULL &&
                edr_store_reserve_bytes(dir) < (off_t)EDR_RESERVE_RECORDS * EDR_RECORD_SIZE)
                fprintf(stderr, "edr-recorder: the evidence partition is full: record %u "
                        "used the space reserve (%lld bytes left)\n", rec.rec.seq,
                        (long long)edr_store_reserve_bytes(dir));
        }
        rec.st.heartbeat++;
        vbus_rec_store(bus, &rec.st);
    }
}
