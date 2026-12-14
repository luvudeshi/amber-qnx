/*
 * Amber - the "vehicle bus": a shared-memory region (shm_open) through which
 * vehicle-sim publishes 100 Hz samples and edr-recorder publishes its status.
 *
 * Single writer per field group:
 *   - ring[] / write_idx      written only by vehicle-sim
 *   - rec (seqlock protected) written only by edr-recorder
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#ifndef AMBER_VEHICLE_BUS_H
#define AMBER_VEHICLE_BUS_H

#include <stdint.h>
#include "edr_types.h"

#define VBUS_NAME     "/amber_vbus"
#define VBUS_MAGIC    0x41564231u  /* "AVB1" */
#define VBUS_RING     256          /* 2.56 s of samples */

enum rec_state {
    REC_STATE_STARTING   = 0,
    REC_STATE_ARMED      = 1,
    REC_STATE_CAPTURING  = 2,
    REC_STATE_COMMITTING = 3,
};

typedef struct {
    uint32_t state;           /* enum rec_state                              */
    uint32_t events;          /* events triggered                            */
    uint32_t commits_on_time; /* phase-1 commits within EDR_PHASE1_DEADLINE_MS */
    uint32_t commits_late;    /* committed, but after the deadline           */
    uint32_t commits_failed;  /* write/fsync/rename failed                   */
    uint32_t last_seq;        /* sequence number of last committed record    */
    uint32_t last_commit_us;  /* our own commit duration for the last record */
    uint32_t samples_seen;
    uint32_t samples_overrun; /* samples lost because recorder fell behind   */
    uint32_t heartbeat;       /* increments every recorder tick              */
    /* Per-tick deadline accounting of the 10 ms loop (platform.h). Counts
     * only. Appended, so an older reader of the bus still finds the fields
     * above where it expects them.
     *   ticks_total   ticks due since the recorder armed
     *   ticks_late    serviced over one period late although the recorder
     *                 was waiting for them: it did not get the CPU
     *   ticks_missed  a period overdue while the recorder was still busy with
     *                 its own work (a commit); its samples stay in the ring
     * on time = ticks_total - ticks_late - ticks_missed */
    uint32_t ticks_total;
    uint32_t ticks_late;
    uint32_t ticks_missed;
} rec_status_t;

typedef struct {
    uint32_t magic;
    uint32_t version;
    uint32_t write_idx;       /* number of samples ever written (atomic)     */
    uint32_t scenario;        /* current scenario id (informational)         */
    edr_sample_t ring[VBUS_RING];

    uint32_t rec_seq;         /* seqlock: odd while the recorder is writing  */
    rec_status_t rec;
} vehicle_bus_t;

/* Map (and optionally create) the bus. Returns NULL on error (errno set). */
vehicle_bus_t *vbus_open(int create);

/* --- writer side (vehicle-sim) --- */
void vbus_publish(vehicle_bus_t *bus, const edr_sample_t *s);

/* --- reader side (edr-recorder) ---
 * Copies samples with index in [*next, write_idx) into out (max n).
 * Returns number copied; advances *next. *overrun receives samples skipped
 * because the reader fell more than VBUS_RING behind. */
int vbus_read_new(vehicle_bus_t *bus, uint32_t *next, edr_sample_t *out, int n,
                  uint32_t *overrun);

/* latest sample (for telemetry); returns 0 if none yet */
int vbus_latest(vehicle_bus_t *bus, edr_sample_t *out);

/* recorder status, seqlock protected */
void vbus_rec_store(vehicle_bus_t *bus, const rec_status_t *st);
void vbus_rec_load(vehicle_bus_t *bus, rec_status_t *st);

#endif
