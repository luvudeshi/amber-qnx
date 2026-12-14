/* Amber - Part 563 event trigger and time zero.  SPDX-License-Identifier: Apache-2.0 */
#include "crash_detect.h"

#include <math.h>
#include <string.h>

void crash_detect_init(crash_detect_t *cd)
{
    memset(cd, 0, sizeof(*cd));
}

static float inc_at(const crash_detect_t *cd, uint32_t k)
{
    return cd->inc[k % CD_HIST];
}

/* delta-V over the 20 ms ending at sample k (k >= 1) */
static float dv20_at(const crash_detect_t *cd, uint32_t k)
{
    return inc_at(cd, k - 1) + inc_at(cd, k);
}

int crash_detect_feed(crash_detect_t *cd, const edr_sample_t *s)
{
    uint32_t k = cd->n++;
    cd->inc[k % CD_HIST] = edr_dv_increment_kmh(s->accel_long_g);
    cd->t_ms[k % CD_HIST] = s->t_ms;

    /* time zero: start of the first 20 ms interval with more than 0.8 km/h;
     * the event lasts until the 20 ms delta-V is 0.8 km/h or less again */
    if (k >= 1) {
        if (!crash_detect_event_ended(dv20_at(cd, k))) {
            if (!cd->in_event) {
                cd->in_event = 1;
                cd->tz_n = k >= 2 ? k - 2 : 0;
            }
        } else {
            cd->in_event = 0;
        }
    }

    /* recompute (15 adds) rather than keep a running sum: no float drift */
    uint32_t w = cd->n < EDR_TRIGGER_SAMPLES ? cd->n : EDR_TRIGGER_SAMPLES;
    float sum = 0.0f;
    for (uint32_t i = 0; i < w; i++)
        sum += inc_at(cd, k - i);
    return fabsf(sum) >= EDR_TRIGGER_DV_KMH;
}

uint32_t crash_detect_window(const crash_detect_t *cd, float *inc,
                             uint32_t *time_zero_ms)
{
    if (cd->n == 0) {
        *time_zero_ms = 0;
        return 0;
    }
    uint32_t last = cd->n - 1;   /* the triggering sample */
    uint32_t max_back = last < CD_TZ_MAX_BACK ? last : CD_TZ_MAX_BACK;
    uint32_t tz;

    if (cd->in_event && last - cd->tz_n <= max_back) {
        tz = cd->tz_n;
    } else {
        /* The event began before the trigger window (or the 20 ms delta-V is
         * not above 0.8 km/h at the trigger): take the first 20 ms interval
         * over 0.8 km/h inside the window; failing that, the sample just
         * before the window, so the window's 15 increments are the curve. */
        uint32_t w = last < EDR_TRIGGER_SAMPLES ? last : EDR_TRIGGER_SAMPLES;
        uint32_t first = last - w + 1;          /* oldest sample of the window */
        tz = last - w;                          /* default: just before it */
        for (uint32_t k = first; k <= last; k++) {
            if (!crash_detect_event_ended(dv20_at(cd, k))) {
                uint32_t start = k >= 2 ? k - 2 : 0;
                tz = start < last - max_back ? last - max_back : start;
                break;
            }
        }
    }

    uint32_t back = last - tz;
    for (uint32_t i = 0; i < back; i++)
        inc[i] = inc_at(cd, tz + 1 + i);
    *time_zero_ms = cd->t_ms[tz % CD_HIST];
    return back;
}
