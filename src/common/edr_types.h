/*
 * Amber - crash-proof event data recorder for QNX 8.0
 * Shared constants and the per-sample data layout.
 *
 * Field choices follow US 49 CFR Part 563 (Event Data Recorders):
 *   - pre-crash data covers 5 s before time zero (Part 563 requires 2 Hz;
 *     Amber records at 100 Hz),
 *   - longitudinal delta-V is recorded every 10 ms from 0 to 250 ms,
 *   - an "event" is triggered by a longitudinal delta-V of >= 8 km/h
 *     within a 150 ms interval.
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#ifndef AMBER_EDR_TYPES_H
#define AMBER_EDR_TYPES_H

#include <stdint.h>

#define AMBER_SAMPLE_HZ        100
#define AMBER_SAMPLE_MS        10

#define EDR_PRE_SECONDS        5
#define EDR_PRE_SAMPLES        (EDR_PRE_SECONDS * AMBER_SAMPLE_HZ)   /* 500 */
#define EDR_DV_POINTS          26      /* 0, 10, ... 250 ms */
#define EDR_TRIGGER_WINDOW_MS  150
#define EDR_TRIGGER_SAMPLES    (EDR_TRIGGER_WINDOW_MS / AMBER_SAMPLE_MS) /* 15 */
#define EDR_TRIGGER_DV_KMH     8.0f
#define EDR_AIRBAG_DV_KMH      25.0f   /* simulated airbag deployment threshold */

/* Our own software deadline: a captured record must be durable on the
 * Power-Safe filesystem within this many ms after capture completes
 * (models the energy reserve of the EDR's backup capacitors). */
#define EDR_COMMIT_DEADLINE_MS 150

#define AMBER_G                9.80665f

/* One vehicle sample, produced at 100 Hz by vehicle-sim. 28 bytes, no padding. */
typedef struct {
    uint32_t t_ms;          /* simulation time, ms since sim start           */
    float    speed_kmh;     /* indicated vehicle speed                       */
    float    accel_long_g;  /* longitudinal acceleration, + = forward        */
    float    accel_lat_g;   /* lateral acceleration, + = left                */
    float    throttle_pct;  /* accelerator pedal, 0..100 %                   */
    float    steering_deg;  /* steering wheel angle, + = left                */
    uint8_t  brake_on;      /* service brake on/off                          */
    uint8_t  belt_driver;   /* driver safety belt buckled                    */
    uint8_t  abs_active;    /* ABS activity                                  */
    uint8_t  airbag_lamp;   /* frontal airbag warning lamp                   */
} edr_sample_t;

_Static_assert(sizeof(edr_sample_t) == 28, "edr_sample_t must be 28 bytes");

/* delta-V contributed by one sample (km/h), from longitudinal accel in g */
static inline float edr_dv_increment_kmh(float accel_long_g)
{
    return accel_long_g * AMBER_G * (AMBER_SAMPLE_MS / 1000.0f) * 3.6f;
}

#endif
