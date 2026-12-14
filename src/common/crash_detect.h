/*
 * Amber - Part 563 event trigger.
 *
 * An event is triggered when the cumulative longitudinal delta-V over the most
 * recent 150 ms (15 samples at 100 Hz) reaches 8 km/h in magnitude.
 * "Time zero" for the recorded delta-V curve is the first sample of that
 * 150 ms window, so the window's own increments become the first 15 points
 * of the 0..250 ms curve.
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#ifndef AMBER_CRASH_DETECT_H
#define AMBER_CRASH_DETECT_H

#include <stdint.h>
#include "edr_types.h"

typedef struct {
    float    inc[EDR_TRIGGER_SAMPLES];   /* per-sample dv increments, km/h */
    uint32_t t_ms[EDR_TRIGGER_SAMPLES];
    uint32_t idx;                        /* next write slot */
    uint32_t count;
} crash_detect_t;

void crash_detect_init(crash_detect_t *cd);

/* Feed one sample. Returns 1 if the trigger condition is met on this sample. */
int crash_detect_feed(crash_detect_t *cd, const edr_sample_t *s);

/* After a trigger: copy the window's increments (oldest first) into inc[],
 * return the count (EDR_TRIGGER_SAMPLES) and the time of the oldest one. */
uint32_t crash_detect_window(const crash_detect_t *cd, float *inc,
                             uint32_t *time_zero_ms);

#endif
