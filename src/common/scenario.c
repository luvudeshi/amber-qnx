/* Amber - scripted vehicle scenarios.  SPDX-License-Identifier: Apache-2.0 */
#include "scenario.h"

#include <math.h>
#include <string.h>

#define PI_F 3.14159265f

typedef struct {
    float    start_kmh;
    uint8_t  belt;
    uint32_t impact_ms;     /* 0 = none */
    float    impact_dv_kmh; /* delta-V of the impact pulse           */
    float    impact_len_ms; /* pulse duration                        */
    float    impact_peak_g; /* if > 0, use this peak instead of dv   */
    uint8_t  lamp;          /* airbag warning lamp on                */
} scn_def_t;

static const scn_def_t DEFS[SCN_COUNT] = {
    [SCN_IDLE]       = { 0.0f,   1, 0,    0,     0,   0,    0 },
    [SCN_HIGHWAY]    = { 100.0f, 1, 0,    0,     0,   0,    0 },
    [SCN_HARD_BRAKE] = { 80.0f,  1, 0,    0,     0,   0,    0 },
    [SCN_REAR_END]   = { 50.0f,  0, 6700, 17.0f, 90,  0,    1 },
    [SCN_FRONTAL]    = { 90.0f,  1, 7500, 38.0f, 110, 0,    0 },
    [SCN_POTHOLE]    = { 60.0f,  1, 6000, 0.0f,  30,  4.0f, 0 },
};

/* After the impact: a small rebound (about 3% of the impact delta-V, kept
 * under 0.8 km/h per 20 ms so it is not a new event), a coast, then 0.5 g. */
#define REBOUND_MS        60.0f
#define REBOUND_FRACTION  0.03f
#define POST_CRASH_COAST_MS 500u

static const char *NAMES[SCN_COUNT] = {
    "idle", "highway", "hard-brake", "rear-end", "frontal", "pothole",
};

const char *scenario_name(int id)
{
    return (id >= 0 && id < SCN_COUNT) ? NAMES[id] : "unknown";
}

uint32_t scenario_impact_ms(scenario_id_t id)
{
    return (id < SCN_COUNT && DEFS[id].impact_dv_kmh > 0) ? DEFS[id].impact_ms : 0;
}

static float noise(vehicle_t *v, float amp)
{
    /* xorshift32: deterministic, repeatable runs */
    uint32_t x = v->rng;
    x ^= x << 13; x ^= x >> 17; x ^= x << 5;
    v->rng = x;
    return amp * (((float)(x & 0xffff) / 32767.5f) - 1.0f);
}

void vehicle_init(vehicle_t *v, uint32_t seed)
{
    memset(v, 0, sizeof(*v));
    v->rng = seed ? seed : 0x9e3779b9u;
    v->id = SCN_IDLE;
}

void vehicle_set_scenario(vehicle_t *v, scenario_id_t id)
{
    if (id >= SCN_COUNT)
        id = SCN_IDLE;
    /* A car that is already moving keeps its speed, and the speed controller in
     * vehicle_step() brings it to the new scenario's speed (at most 0.2 g up,
     * 0.15 g down), so going from highway to frontal is not a jump in one sample.
     * From standstill or after a crash the scenario starts at its own speed, as
     * on a test track with a run-up. */
    int moving = !v->crashed && v->speed_kmh > 0.5f;
    v->id = id;
    v->start_ms = v->t_ms;
    if (!moving || DEFS[id].start_kmh <= 0.0f)
        v->speed_kmh = DEFS[id].start_kmh;
    v->crashed = 0;
    v->pulse_active = 0;
    v->pulse_start_ms = 0;   /* 0 = no impact/jolt pulse yet in this scenario */
    v->crash_end_ms = 0;
    v->airbag_lamp = DEFS[id].lamp;
}

void vehicle_set_airbag_lamp(vehicle_t *v, int on)
{
    v->airbag_lamp = on ? 1 : 0;
}

/* half-sine peak (g) that gives dv_kmh over len_ms */
static float half_sine_peak_g(float dv_kmh, float len_ms)
{
    float T = len_ms / 1000.0f;
    return dv_kmh / (3.6f * AMBER_G * 2.0f * T / PI_F);
}

/* longitudinal acceleration after the impact pulse has ended */
static float post_crash_g(const vehicle_t *v, const scn_def_t *d)
{
    float tc = (float)(v->t_ms - v->crash_end_ms);
    if (tc < REBOUND_MS)
        return half_sine_peak_g(REBOUND_FRACTION * d->impact_dv_kmh, REBOUND_MS) *
               sinf(PI_F * tc / REBOUND_MS);
    if (v->t_ms - v->crash_end_ms < POST_CRASH_COAST_MS)
        return 0.0f;
    return v->speed_kmh > 0.0f ? -0.5f : 0.0f;
}

static float clampf(float x, float lo, float hi)
{
    return x < lo ? lo : x > hi ? hi : x;
}

void vehicle_step(vehicle_t *v, edr_sample_t *out)
{
    v->t_ms += AMBER_SAMPLE_MS;
    const scn_def_t *d = &DEFS[v->id];
    uint32_t tau = v->t_ms - v->start_ms;

    float target = d->start_kmh;
    float steer = 0.0f;
    int brake = 0;
    float brake_g = 0.0f;

    switch (v->id) {
    case SCN_HIGHWAY:
        steer = 4.0f * sinf(2.0f * PI_F * (float)tau / 8000.0f);
        break;
    case SCN_HARD_BRAKE:
        if (tau >= 6000 && tau < 7600) { brake = 1; brake_g = 0.85f; }
        else if (tau >= 7600)            target = (tau < 10000) ? 32.0f : 60.0f;
        break;
    case SCN_REAR_END:
        if (tau >= 6000) { brake = 1; brake_g = 0.8f; }
        break;
    case SCN_FRONTAL:
        if (tau >= 6300) steer = clampf((float)(tau - 6300) / 300.0f, 0.0f, 1.0f) * 15.0f;
        if (tau >= 6450) { brake = 1; brake_g = 0.9f; }
        break;
    case SCN_POTHOLE:
    case SCN_IDLE:
    default:
        break;
    }

    /* start an impact / jolt pulse: once per scenario (a pothole jolt does not
     * set 'crashed', so without this it would re-fire every 30 ms) */
    if (d->impact_ms && !v->crashed && !v->pulse_active && v->pulse_start_ms == 0 &&
        tau >= d->impact_ms) {
        v->pulse_active = 1;
        v->pulse_start_ms = v->t_ms;
        v->pulse_ms = d->impact_len_ms;
        if (d->impact_peak_g > 0) {
            v->pulse_peak_g = d->impact_peak_g;
        } else {
            /* half-sine: dv = A * g * (2T/pi) * 3.6  ->  A = dv / (...) */
            v->pulse_peak_g = half_sine_peak_g(d->impact_dv_kmh, d->impact_len_ms);
        }
    }

    float throttle = 0.0f;
    float a_g;
    if (v->crashed) {
        a_g = post_crash_g(v, d);
        brake = a_g < 0.0f;
        steer = 0.0f;
    } else if (brake) {
        a_g = v->speed_kmh > 0.0f ? -brake_g : 0.0f;
    } else if (target > 0.0f) {
        float err = target - v->speed_kmh;
        a_g = clampf(0.02f * err, -0.15f, 0.2f);
        throttle = clampf(15.0f + 4.0f * err, 0.0f, 100.0f);
    } else {
        a_g = 0.0f;
    }

    if (v->pulse_active) {
        float t = (float)(v->t_ms - v->pulse_start_ms);
        if (t <= v->pulse_ms) {
            a_g = -v->pulse_peak_g * sinf(PI_F * t / v->pulse_ms);
            throttle = 0.0f;
        } else {
            v->pulse_active = 0;
            if (d->impact_dv_kmh > 0) {   /* pothole jolt is not a crash */
                v->crashed = 1;
                /* the pulse ended at pulse_start + pulse_ms, between samples */
                v->crash_end_ms = v->pulse_start_ms + (uint32_t)v->pulse_ms;
                a_g = post_crash_g(v, d);
                brake = a_g < 0.0f;
                steer = 0.0f;
            }
        }
    }

    if (v->speed_kmh > 0.5f)
        a_g += noise(v, 0.01f);

    v->speed_kmh += edr_dv_increment_kmh(a_g);
    if (v->speed_kmh < 0.0f)
        v->speed_kmh = 0.0f;

    float lat_g = v->speed_kmh > 1.0f ? steer * v->speed_kmh * 0.0002f : 0.0f;

    memset(out, 0, sizeof(*out));
    out->t_ms = v->t_ms;
    out->speed_kmh = v->speed_kmh;
    out->accel_long_g = a_g;
    out->accel_lat_g = lat_g;
    out->throttle_pct = throttle;
    out->steering_deg = steer;
    out->brake_on = (uint8_t)brake;
    out->belt_driver = d->belt;
    out->abs_active = (uint8_t)(brake && brake_g >= 0.8f && v->speed_kmh > 15.0f);
    out->airbag_lamp = v->airbag_lamp;
}
