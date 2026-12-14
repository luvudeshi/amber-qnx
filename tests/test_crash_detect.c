/* Part 563 trigger: fires at >= 8 km/h within 150 ms, not below.
 * SPDX-License-Identifier: Apache-2.0 */
#include "check.h"
#include "crash_detect.h"
#include "scenario.h"

/* constant deceleration that gives exactly `dv` km/h over 150 ms */
static int fires_for(float dv_kmh_over_150ms)
{
    crash_detect_t cd;
    crash_detect_init(&cd);
    float g = dv_kmh_over_150ms / (AMBER_G * 0.150f * 3.6f);
    int fired = 0;
    for (int i = 0; i < 15; i++) {
        edr_sample_t s = { .t_ms = (uint32_t)i * 10, .accel_long_g = -g };
        fired |= crash_detect_feed(&cd, &s);
    }
    return fired;
}

static int scenario_fires(scenario_id_t id, uint32_t *at_ms)
{
    vehicle_t v;
    vehicle_init(&v, 42);
    vehicle_set_scenario(&v, id);
    crash_detect_t cd;
    crash_detect_init(&cd);
    for (int i = 0; i < 1500; i++) {        /* 15 s */
        edr_sample_t s;
        vehicle_step(&v, &s);
        if (crash_detect_feed(&cd, &s)) {
            if (at_ms) *at_ms = s.t_ms;
            return 1;
        }
    }
    return 0;
}

int main(void)
{
    CHECK(!fires_for(7.5f));
    CHECK(fires_for(8.5f));
    CHECK(fires_for(30.0f));

    /* accelerating hard forward (e.g. rear impact from behind) also counts */
    crash_detect_t cd;
    crash_detect_init(&cd);
    int fired = 0;
    for (int i = 0; i < 15; i++) {
        edr_sample_t s = { .accel_long_g = +2.0f };
        fired |= crash_detect_feed(&cd, &s);
    }
    CHECK(fired);   /* 2 g for 150 ms = 10.6 km/h */

    uint32_t at = 0;
    CHECK_MSG(!scenario_fires(SCN_HIGHWAY, NULL), "highway must not trigger");
    CHECK_MSG(!scenario_fires(SCN_HARD_BRAKE, NULL), "emergency braking must not trigger");
    CHECK_MSG(!scenario_fires(SCN_POTHOLE, NULL), "pothole jolt must not trigger");
    CHECK_MSG(scenario_fires(SCN_REAR_END, &at), "rear-end must trigger");
    CHECK_MSG(at >= 6700 && at <= 6800, "rear-end trigger at %u ms", at);
    CHECK_MSG(scenario_fires(SCN_FRONTAL, &at), "frontal must trigger");
    CHECK_MSG(at >= 7500 && at <= 7600, "frontal trigger at %u ms", at);
    CHECK_DONE();
}
