/* Amber - Part 563 event trigger.  SPDX-License-Identifier: Apache-2.0 */
#include "crash_detect.h"

#include <math.h>
#include <string.h>

void crash_detect_init(crash_detect_t *cd)
{
    memset(cd, 0, sizeof(*cd));
}

int crash_detect_feed(crash_detect_t *cd, const edr_sample_t *s)
{
    cd->inc[cd->idx] = edr_dv_increment_kmh(s->accel_long_g);
    cd->t_ms[cd->idx] = s->t_ms;
    cd->idx = (cd->idx + 1) % EDR_TRIGGER_SAMPLES;
    if (cd->count < EDR_TRIGGER_SAMPLES)
        cd->count++;

    /* recompute (15 adds) rather than keep a running sum: no float drift */
    float sum = 0.0f;
    for (uint32_t i = 0; i < cd->count; i++)
        sum += cd->inc[i];
    return fabsf(sum) >= EDR_TRIGGER_DV_KMH;
}

uint32_t crash_detect_window(const crash_detect_t *cd, float *inc,
                             uint32_t *time_zero_ms)
{
    uint32_t n = cd->count;
    uint32_t start = (cd->idx + EDR_TRIGGER_SAMPLES - n) % EDR_TRIGGER_SAMPLES;
    for (uint32_t i = 0; i < n; i++)
        inc[i] = cd->inc[(start + i) % EDR_TRIGGER_SAMPLES];
    *time_zero_ms = n ? cd->t_ms[start] : 0;
    return n;
}
