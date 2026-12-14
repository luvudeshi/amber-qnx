/*
 * Amber - edr-recorder: the hard real-time crash recorder.
 *
 * Runs at the highest priority (SCHED_FIFO 63 by default) with all memory
 * locked (mlockall), woken every 10 ms by a QNX timer pulse. Each tick it
 * drains new samples from the vehicle bus into the recorder state machine.
 * Phase 1 is sealed at the trigger and must hit the disk within
 * EDR_PHASE1_DEADLINE_MS. Phase 2 is sealed only if the 250 ms pulse finishes.
 *
 * The recorder does no networking and no dynamic allocation in its loop.
 *
 * Usage: edr-recorder [-d dir] [-P priority]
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

#include "edr_store.h"
#include "platform.h"
#include "recorder.h"
#include "vehicle_bus.h"

static recorder_t rec;
static edr_sample_t batch[64];

static uint32_t next_ignition_cycle(const char *dir)
{
    char path[512];
    snprintf(path, sizeof path, "%s/ignition", dir);
    unsigned v = 0;
    FILE *f = fopen(path, "r");
    if (f) {
        if (fscanf(f, "%u", &v) != 1)
            v = 0;
        fclose(f);
    }
    v++;
    f = fopen(path, "w");
    if (f) {
        fprintf(f, "%u\n", v);
        fflush(f);
        fsync(fileno(f));
        fclose(f);
    }
    return v;
}

static void log_commit(const char *dir, uint32_t seq, int phase, uint32_t us,
                       int on_time, int rc)
{
    /* best-effort human log; the durable evidence is the record itself */
    char path[512];
    snprintf(path, sizeof path, "%s/commit.log", dir);
    FILE *f = fopen(path, "a");
    if (f) {
        const char *result = rc ? "FAILED" : phase == EDR_PHASE_PRE
            ? (on_time ? "ON_TIME" : "LATE") : "OK";
        fprintf(f, "seq=%u phase=%s commit_us=%u deadline_ms=%u result=%s\n",
                seq, phase == EDR_PHASE_PRE ? "pre" : "full", us,
                EDR_PHASE1_DEADLINE_MS, result);
        fclose(f);
    }
}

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
    mkdir(dir, 0750);

    int rc = plat_rt_setup(prio, 1);
    if (rc != 0)
        fprintf(stderr, "edr-recorder: rt setup: %s\n", strerror(-rc));

    int removed = edr_store_cleanup_tmp(dir);
    if (removed)
        fprintf(stderr, "edr-recorder: removed %d interrupted commit(s)\n", removed);

    rc = recorder_open(&rec, dir, next_ignition_cycle(dir));
    if (rc != 0) {
        fprintf(stderr, "edr-recorder: open %s: %s\n", dir, strerror(-rc));
        return 1;
    }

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
    fprintf(stderr, "edr-recorder: armed on %s, priority %d, dir %s, next seq %u, "
            "ignition cycle %u\n", plat_name(), prio, dir, rec.next_seq, rec.ignition_cycle);

    for (;;) {
        plat_ticker_wait(&tk);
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
            log_commit(dir, rec.rec.seq, phase, us, on_time, crc);
        }
        rec.st.heartbeat++;
        vbus_rec_store(bus, &rec.st);
    }
}
