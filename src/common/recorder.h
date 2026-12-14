/*
 * Amber - recorder state machine (portable; driven by edr-recorder's
 * real-time loop on QNX, and directly by the unit tests on the host).
 *
 *   ARMED      samples fill a 20.3 s ring at 100 Hz
 *   COMMITTING phase 1 is frozen: caller commits event_N_pre.edr immediately.
 *              Both pre-crash windows end at time zero: pre[] holds the last
 *              5 s at 100 Hz and pre10[] every 10th sample back to -19.9 s.
 *   CAPTURING  phase 1 is durable; delta-V accumulates out to 250 ms (and
 *              internally up to 300 ms, for the maximum delta-V)
 *   COMMITTING phase 2 is complete: caller commits event_N_full.edr
 *
 * Maximum delta-V is taken over 0 to 300 ms or end of event + 30 ms, whichever
 * is shorter (Part 563). Phase 2 is committed when the 26 stored points
 * (0 to 250 ms) and the points that window needs are in, so at 250 ms after
 * time zero when the event has ended by 220 ms, otherwise up to 300 ms.
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#ifndef AMBER_RECORDER_H
#define AMBER_RECORDER_H

#include <stdint.h>
#include "crash_detect.h"
#include "edr_record.h"
#include "vehicle_bus.h"

#define RECORDER_HOLDOFF_SAMPLES 100   /* 1 s after a commit before re-arming */

/* 100 Hz history: enough that the 10 Hz window can end at time zero, which is
 * up to CD_TZ_MAX_BACK samples before the trigger. 2030 samples, about 57 KB,
 * static and covered by the recorder's mlockall. */
#define RECORDER_HIST    2030
_Static_assert(RECORDER_HIST >= CD_TZ_MAX_BACK + (EDR_PRE10_SAMPLES - 1) * EDR_PRE10_STRIDE + 1,
               "history too short for a 20 s window ending at time zero");
_Static_assert(RECORDER_HIST >= CD_TZ_MAX_BACK + EDR_PRE_SAMPLES, "history too short");

/* delta-V points kept internally: 0, 10, ... 300 ms (dv_kmh[] stores 0..250) */
#define RECORDER_DV_MAX  (EDR_MAXDV_WINDOW_MS / AMBER_SAMPLE_MS + 1)
_Static_assert(RECORDER_DV_MAX >= EDR_DV_POINTS, "dv buffer");
_Static_assert(CD_TZ_MAX_BACK + 1 < EDR_DV_POINTS, "phase 1 must leave points for phase 2");

typedef struct {
    edr_sample_t   hist[RECORDER_HIST];   /* last 20.3 s at 100 Hz */
    uint32_t       hist_head;             /* next write slot */
    uint32_t       hist_count;
    crash_detect_t cd;
    edr_record_t   rec;
    float          dv[RECORDER_DV_MAX];   /* cumulative delta-V from time zero */
    uint32_t       dv_n;                  /* valid points in dv[] */
    uint32_t       eoe_i;                 /* end of event, as a dv[] index; 0 = not yet */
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
