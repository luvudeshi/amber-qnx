/*
 * Amber - recorder state machine (portable; driven by edr-recorder's
 * real-time loop on QNX, and directly by the unit tests on the host).
 *
 *   ARMED      every sample goes into the 5 s ring buffer and the trigger
 *   CAPTURING  trigger fired: the pre-crash buffer is frozen into the record
 *              and delta-V is accumulated out to 250 ms after time zero
 *   COMMITTING record complete: caller seals + commits it (recorder_commit)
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
    ringbuf_t      rb;
    crash_detect_t cd;
    edr_record_t   rec;
    uint32_t       dv_n;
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

/* Feed one sample. Returns 1 when a record is complete and must be committed. */
int recorder_feed(recorder_t *r, const edr_sample_t *s);

/* Seal (hash + sign) and durably commit the completed record, then re-arm.
 * Returns 0 or -errno. */
int recorder_commit(recorder_t *r);

#endif
