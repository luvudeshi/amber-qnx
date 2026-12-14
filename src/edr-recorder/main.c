/*
 * Amber - edr-recorder: the hard real-time crash recorder.
 *
 * Runs at the highest priority (SCHED_FIFO 63 by default) with all memory
 * locked (mlockall), woken every 10 ms by a QNX timer pulse. Each tick it
 * drains new samples from the vehicle bus into the recorder state machine.
 * When a record completes it is sealed and committed to the Power-Safe
 * filesystem, and our own commit time is checked against the 150 ms
 * energy-reserve deadline (EDR_COMMIT_DEADLINE_MS).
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

static void log_commit(const char *dir, uint32_t seq, uint32_t us, int on_time, int rc)
{
    /* best-effort human log; the durable evidence is the record itself */
    char path[512];
    snprintf(path, sizeof path, "%s/commit.log", dir);
    FILE *f = fopen(path, "a");
    if (f) {
        fprintf(f, "seq=%u commit_us=%u deadline_ms=%u result=%s\n", seq, us,
                EDR_COMMIT_DEADLINE_MS, rc ? "FAILED" : on_time ? "ON_TIME" : "LATE");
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
            if (!recorder_feed(&rec, &batch[i]))
                continue;
            /* record complete: our own deadline starts now */
            rec.st.state = REC_STATE_COMMITTING;
            vbus_rec_store(bus, &rec.st);
            uint64_t t0 = plat_now_ns();
            int crc = recorder_commit(&rec);
            uint32_t us = (uint32_t)((plat_now_ns() - t0) / 1000u);
            int on_time = crc == 0 && us <= EDR_COMMIT_DEADLINE_MS * 1000u;
            if (crc == 0) {
                if (on_time) rec.st.commits_on_time++;
                else         rec.st.commits_late++;
            }
            rec.st.last_commit_us = us;
            fprintf(stderr, "edr-recorder: record %u %s, max dV %.1f km/h%s, commit %s\n",
                    rec.rec.seq, crc ? "FAILED" : "committed", rec.rec.max_dv_kmh,
                    (rec.rec.flags & EDR_FLAG_LOCKED) ? " (locked)" : "",
                    crc ? strerror(-crc) : on_time ? "within deadline" : "LATE");
            log_commit(dir, rec.rec.seq, us, on_time, crc);
        }
        rec.st.heartbeat++;
        vbus_rec_store(bus, &rec.st);
    }
}
