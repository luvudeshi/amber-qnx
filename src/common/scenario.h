/*
 * Amber - simulated vehicle with scripted, repeatable driving scenarios.
 * Longitudinal physics plus crash pulses modelled as half-sine decelerations
 * (the standard shape used for crash-test pulses).
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#ifndef AMBER_SCENARIO_H
#define AMBER_SCENARIO_H

#include <stdint.h>
#include "edr_types.h"

typedef enum {
    SCN_IDLE       = 0,  /* parked                                        */
    SCN_HIGHWAY    = 1,  /* 100 km/h cruise, gentle curves, no event       */
    SCN_HARD_BRAKE = 2,  /* emergency stop, no impact: must NOT trigger    */
    SCN_REAR_END   = 3,  /* city, late braking, 21 km/h dV, belt unbuckled */
    SCN_FRONTAL    = 4,  /* highway, evasive steer + brake, 38 km/h dV     */
    SCN_POTHOLE    = 5,  /* sharp but short jolt: must NOT trigger         */
    SCN_COUNT
} scenario_id_t;

typedef struct {
    scenario_id_t id;
    uint32_t t_ms;          /* sim time                              */
    uint32_t start_ms;      /* when the current scenario started     */
    float    speed_kmh;
    float    heading_deg;
    int      crashed;
    /* active crash pulse */
    int      pulse_active;
    uint32_t pulse_start_ms;
    float    pulse_peak_g;
    float    pulse_ms;
    uint32_t rng;
} vehicle_t;

const char *scenario_name(int id);
void vehicle_init(vehicle_t *v, uint32_t seed);
void vehicle_set_scenario(vehicle_t *v, scenario_id_t id);
/* Advance 10 ms and produce the sample for the new time. */
void vehicle_step(vehicle_t *v, edr_sample_t *out);

/* Scenario timing (for tests and the dashboard). Returns ms from scenario
 * start to impact, or 0 for scenarios without an impact. */
uint32_t scenario_impact_ms(scenario_id_t id);

#endif
