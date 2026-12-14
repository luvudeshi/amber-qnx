/*
 * Amber - recorder state machine (portable; driven by edr-recorder's
 * real-time loop on QNX, and directly by the unit tests on the host).
 *
 *   ARMED      samples fill the 20 s / 10 Hz ring and the 5 s / 100 Hz ring
 *   COMMITTING phase 1 is frozen: caller commits event_N_pre.edr immediately
 *   CAPTURING  phase 1 is durable; delta-V accumulates out to 250 ms
 *   COMMITTING phase 2 is complete: caller commits event_N_full.edr
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#ifndef AMBER_RECORDER_H
#define AMBER_RECORDER_H

#include <stdint.h>
#include "crash_detect.h"
#include "edr_record.h"
#include "ringbuf.h"
#include "vehicle_bus.h"

#define RECORDER_HOLDOFF_SAMPLES 100   /* 1 s after a commit before re-arming */

typedef struct {
    ringbuf_t      rb;         /* last 5 s at 100 Hz */
    ringbuf_t      slow;       /* last 20 s at 10 Hz */
    uint32_t       slow_div;   /* samples since the last 10 Hz point */
    crash_detect_t cd;
    edr_record_t   rec;
    uint32_t       dv_n;
    int            commit_phase; /* EDR_PHASE_PRE or EDR_PHASE_FULL */
    uint64_t       phase1_t0_ns; /* monotonic time at the phase-1 trigger */
    uint32_t       holdoff;
    uint32_t       next_seq;
    uint8_t        last_hash[32];
    uint8_t        sk[64];
    uint8_t        pk[32];
    uint32_t       ignition_cycle;
    rec_status_t   st;
    char           dir[256];
} recorder_t;

/* Load/create the device key and find the end of the existing hash chain.
 * Returns 0 or -errno. */
int recorder_open(recorder_t *r, const char *dir, uint32_t ignition_cycle);

/* Feed one sample. Returns EDR_PHASE_PRE or EDR_PHASE_FULL when that phase
 * must be committed now, otherwise 0. */
int recorder_feed(recorder_t *r, const edr_sample_t *s);

/* Seal and durably commit the phase recorder_feed just returned.
 * Phase 1 stays in CAPTURING. Phase 2 re-arms. Returns 0 or -errno. */
int recorder_commit(recorder_t *r);

#endif
