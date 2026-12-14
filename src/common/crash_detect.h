/*
 * Amber - Part 563 event trigger, time zero and end of event.
 *
 * Trigger: the cumulative longitudinal delta-V over the most recent 150 ms
 * (15 samples at 100 Hz) reaches 8 km/h in magnitude.
 *
 * Time zero (Part 563, continuously running algorithm): the first point of the
 * interval in which a cumulative longitudinal delta-V of over 0.8 km/h is
 * reached within 20 ms. At 100 Hz that is two sample increments, so when
 * |inc[k-1] + inc[k]| first exceeds 0.8 km/h, time zero is sample k-2 (the
 * start of that 20 ms interval). The recorded delta-V is cumulative from time
 * zero: 0 at time zero, then one increment per 10 ms.
 *
 * End of event: the first point after time zero where the delta-V within
 * 20 ms is 0.8 km/h or less again.
 *
 * Time zero is tracked continuously, so ordinary braking (about 0.64 km/h in
 * 20 ms at 0.9 g) does not set it, and a crash pulse sets it at its onset.
 * When an event began earlier than the trigger window (for example braking
 * harder than about 1.13 g into an impact), time zero is taken as the first
 * such point inside the trigger window instead, so it is never more than
 * CD_TZ_MAX_BACK samples before the triggering sample.
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#ifndef AMBER_CRASH_DETECT_H
#define AMBER_CRASH_DETECT_H

#include <math.h>
#include <stdint.h>
#include "edr_types.h"

#define EDR_TZ_DV_KMH        0.8f  /* time zero / end of event: delta-V within 20 ms */
#define EDR_TZ_WINDOW_MS     20
#define EDR_MAXDV_WINDOW_MS  300   /* maximum delta-V: 0 to 300 ms ...              */
#define EDR_EOE_TAIL_MS      30    /* ... or end of event + 30 ms, if shorter       */

/* Time zero is at most this many samples before the sample that triggered:
 * the start of the 20 ms interval that begins the 150 ms trigger window. */
#define CD_TZ_MAX_BACK       (EDR_TRIGGER_SAMPLES + 1)
#define CD_HIST              32    /* increments kept, > CD_TZ_MAX_BACK + 1 */

_Static_assert(CD_HIST > CD_TZ_MAX_BACK + 1, "crash_detect history too short");

typedef struct {
    float    inc[CD_HIST];   /* per-sample dv increments, km/h, by sample number */
    uint32_t t_ms[CD_HIST];
    uint32_t n;              /* samples fed since init */
    int      in_event;       /* delta-V within 20 ms is above 0.8 km/h */
    uint32_t tz_n;           /* sample number of time zero of the current event */
} crash_detect_t;

void crash_detect_init(crash_detect_t *cd);

/* Feed one sample. Returns 1 if the trigger condition is met on this sample. */
int crash_detect_feed(crash_detect_t *cd, const edr_sample_t *s);

/* After a trigger: the event's time zero. Returns `back`, how many samples
 * before the triggering (newest) sample time zero is (0..CD_TZ_MAX_BACK),
 * stores time zero's t_ms, and copies the increments of the `back` samples
 * after time zero (oldest first, the triggering sample last) into inc[], which
 * must hold CD_TZ_MAX_BACK floats. The cumulative delta-V at time zero is 0;
 * after k samples it is inc[0] + ... + inc[k-1]. */
uint32_t crash_detect_window(const crash_detect_t *cd, float *inc,
                             uint32_t *time_zero_ms);

/* Part 563 end of event: dv20, the cumulative delta-V over the last 20 ms,
 * has fallen to 0.8 km/h or less. */
static inline int crash_detect_event_ended(float dv20_kmh)
{
    return fabsf(dv20_kmh) <= EDR_TZ_DV_KMH;
}

#endif
