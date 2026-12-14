/* Part 563 trigger: fires at >= 8 km/h within 150 ms, not below. Time zero is
 * the start of the first 20 ms interval with more than 0.8 km/h of delta-V.
 * SPDX-License-Identifier: Apache-2.0 */
#include "check.h"
#include "crash_detect.h"
#include "scenario.h"

#include <math.h>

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

/* `quiet` samples at `pre_g`, then `n` samples at `g`; returns the sample
 * number that triggered (or -1) and leaves cd as it was at the trigger. */
static int feed_until_trigger(crash_detect_t *cd, int quiet, float pre_g, int n, float g)
{
    crash_detect_init(cd);
    for (int i = 0; i < quiet + n; i++) {
        edr_sample_t s = { .t_ms = (uint32_t)i * 10, .accel_long_g = i < quiet ? pre_g : g };
        if (crash_detect_feed(cd, &s))
            return i;
    }
    return -1;
}

static void time_zero_checks(void)
{
    crash_detect_t cd;
    float inc[CD_TZ_MAX_BACK];
    uint32_t t0;

    /* 8.5 km/h in 150 ms after quiet driving: time zero is the last quiet
     * sample (the start of the first 20 ms over 0.8 km/h), and the window
     * holds exactly the 15 pulse increments. */
    float g85 = 8.5f / (AMBER_G * 0.150f * 3.6f);
    int at = feed_until_trigger(&cd, 50, 0.0f, 15, -g85);
    CHECK_MSG(at == 64, "8.5 km/h fired at sample %d", at);
    uint32_t back = crash_detect_window(&cd, inc, &t0);
    CHECK_MSG(back == 15 && t0 == 490, "back %u t0 %u", back, t0);
    float sum = 0.0f;
    for (uint32_t i = 0; i < back; i++)
        sum += inc[i];
    CHECK(fabsf(sum + 8.5f) < 0.01f);

    /* 0.9 g braking is about 0.64 km/h per 20 ms: no time zero during it, so a
     * pulse after 2 s of braking gets its time zero at the pulse onset: the
     * first pulse sample (2000 ms) completes the first 20 ms interval over
     * 0.8 km/h, and that interval starts at 1980 ms. The braking already in
     * the 150 ms window makes this one trigger on that same sample. */
    at = feed_until_trigger(&cd, 200, -0.9f, 15, -15.0f);
    CHECK_MSG(at == 200, "fired at %d", at);
    back = crash_detect_window(&cd, inc, &t0);
    CHECK_MSG(t0 == 1980 && back == 2, "time zero %u back %u after 0.9 g braking", t0, back);

    /* 1.3 g braking is over 0.8 km/h per 20 ms, so the event "starts" with
     * the braking; time zero is then held inside the trigger window. */
    at = feed_until_trigger(&cd, 200, -1.3f, 15, -15.0f);
    CHECK(at >= 200);
    back = crash_detect_window(&cd, inc, &t0);
    CHECK_MSG(back <= CD_TZ_MAX_BACK && t0 == (uint32_t)(at - (int)back) * 10,
              "back %u t0 %u at %d", back, t0, at);

    /* end of event */
    CHECK(crash_detect_event_ended(0.8f));
    CHECK(crash_detect_event_ended(-0.5f));
    CHECK(!crash_detect_event_ended(0.81f));
    CHECK(!crash_detect_event_ended(-1.0f));
}

int main(void)
{
    time_zero_checks();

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

    /* highway, then frontal: the speed eases from 100 to 90 km/h, no step */
    vehicle_t v;
    vehicle_init(&v, 7);
    vehicle_set_scenario(&v, SCN_HIGHWAY);
    edr_sample_t s, prev;
    for (int i = 0; i < 500; i++)
        vehicle_step(&v, &prev);
    vehicle_set_scenario(&v, SCN_FRONTAL);
    float max_step = 0.0f;
    crash_detect_init(&cd);
    fired = 0;
    for (int i = 0; i < 640; i++) {        /* up to the hard braking at 6.45 s */
        vehicle_step(&v, &s);
        float d = s.speed_kmh - prev.speed_kmh;
        if (d < 0) d = -d;
        if (d > max_step) max_step = d;
        fired |= crash_detect_feed(&cd, &s);
        prev = s;
    }
    CHECK_MSG(max_step < 0.2f, "speed step %.2f km/h in one sample", max_step);
    CHECK_MSG(!fired, "slowing to the frontal speed must not trigger");
    CHECK_MSG(s.speed_kmh > 89.0f && s.speed_kmh < 91.0f, "speed %.1f km/h before braking", s.speed_kmh);

    /* lateral dynamics: bicycle model inside the friction circle, yaw rate =
     * lateral acceleration / speed, and each scenario's manoeuvre */
    for (int id = SCN_HIGHWAY; id < SCN_COUNT; id++) {
        vehicle_init(&v, 42);
        vehicle_set_scenario(&v, (scenario_id_t)id);
        float st_max = 0, st_min = 0, ay_max = 0, ay_min = 0, y = 0, y_max = 0, y_impact = 0;
        int abs_while_steering = 0;
        for (int i = 0; i < 1600; i++) {
            vehicle_step(&v, &s);
            float vms = s.speed_kmh / 3.6f;
            CHECK_MSG(s.accel_lat_g * s.accel_lat_g + (v.crashed || v.pulse_active ? 0.0f :
                      s.accel_long_g * s.accel_long_g) <= 1.0f + 0.03f,
                      "%s: outside the friction circle at %u ms", scenario_name(id), s.t_ms);
            if (vms > 1.0f)
                CHECK_MSG(fabsf(v.yaw_rate_dps - s.accel_lat_g * AMBER_G / vms * 57.29578f) < 0.05f,
                          "%s: yaw rate %.2f deg/s at %u ms", scenario_name(id), v.yaw_rate_dps, s.t_ms);
            if (s.steering_deg > st_max) st_max = s.steering_deg;
            if (s.steering_deg < st_min) st_min = s.steering_deg;
            if (s.accel_lat_g > ay_max) ay_max = s.accel_lat_g;
            if (s.accel_lat_g < ay_min) ay_min = s.accel_lat_g;
            if (s.abs_active && fabsf(s.steering_deg) > 20.0f) abs_while_steering = 1;
            y += vms * sinf(v.heading_deg * 0.0174533f) * 0.01f;
            if (fabsf(y) > y_max) y_max = fabsf(y);
            if (v.pulse_active && y_impact == 0.0f) y_impact = y;
        }
        if (id == SCN_HIGHWAY) {          /* 3.5 m to the left lane and back */
            CHECK_MSG(ay_max > 0.12f && ay_max < 0.16f && ay_min < -0.12f, "highway ay %.3f/%.3f", ay_max, ay_min);
            CHECK_MSG(fabsf(y_max - 3.5f) < 0.3f && fabsf(y) < 0.3f && fabsf(v.heading_deg) < 0.5f,
                      "highway lane change %.2f m, back to %.2f m, heading %.2f deg", y_max, y, v.heading_deg);
        } else if (id == SCN_HARD_BRAKE) { /* swerve left then right under ABS */
            CHECK_MSG(st_max > 30.0f && st_min < -30.0f, "hard-brake steer %.0f/%.0f", st_max, st_min);
            CHECK_MSG(ay_max > 0.4f && ay_min < -0.2f, "hard-brake ay %.2f/%.2f", ay_max, ay_min);
            CHECK(abs_while_steering);
            CHECK_MSG(fabsf(v.heading_deg) < 2.0f, "hard-brake heading %.1f deg after", v.heading_deg);
        } else if (id == SCN_FRONTAL) {    /* late evasive steer to the left */
            CHECK_MSG(st_max >= 29.9f && ay_max > 0.4f && ay_max < 0.45f, "frontal steer %.0f ay %.2f", st_max, ay_max);
            CHECK_MSG(y_impact > 1.0f && y_impact < 2.0f, "frontal swerve %.2f m at impact", y_impact);
        } else if (id == SCN_REAR_END) {
            CHECK(ay_max == 0.0f && ay_min == 0.0f);
        }
    }
    CHECK_DONE();
}
