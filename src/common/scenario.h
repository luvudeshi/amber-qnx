/*
 * Amber - simulated vehicle with scripted, repeatable driving scenarios.
 * Longitudinal physics plus crash pulses modelled as half-sine decelerations
 * (the standard shape used for crash-test pulses). After an impact pulse the
 * car rebounds slightly (a small half-sine the other way, about 3% of the
 * impact delta-V), coasts, and from 0.5 s after the pulse slows at 0.5 g.
 *
 * Lateral: a kinematic bicycle model (wheelbase 2.7 m, steering ratio 15:1)
 * turns the steering-wheel angle into the lateral acceleration v^2 tan(d)/L,
 * limited by the tyre friction circle (mu 1.0, shared with the braking g),
 * with a 0.12 s first-order lag for the tyres and the yaw inertia. The yaw
 * rate is the lateral acceleration over the speed (no side slip).
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#ifndef AMBER_SCENARIO_H
#define AMBER_SCENARIO_H

#include <stdint.h>
#include "edr_types.h"

typedef enum {
    SCN_IDLE       = 0,  /* parked                                        */
    SCN_HIGHWAY    = 1,  /* 100 km/h cruise, gentle lane changes, no event */
    SCN_HARD_BRAKE = 2,  /* emergency stop + evasive swerve, no impact:
                            must NOT trigger                               */
    SCN_REAR_END   = 3,  /* city, late braking, 17 km/h dV, belt unbuckled,
                            airbag warning lamp on (an airbag fault)       */
    SCN_FRONTAL    = 4,  /* highway, evasive steer + brake, 38 km/h dV     */
    SCN_POTHOLE    = 5,  /* sharp but short jolt: must NOT trigger         */
    SCN_COUNT
} scenario_id_t;

typedef struct {
    scenario_id_t id;
    uint32_t t_ms;          /* sim time                              */
    uint32_t start_ms;      /* when the current scenario started     */
    float    speed_kmh;
    float    heading_deg;   /* integrated from the yaw rate (illustration) */
    float    lat_g;         /* lateral acceleration, + = left (lagged)     */
    float    yaw_rate_dps;  /* yaw rate = lat accel / speed, + = left       */
    int      crashed;
    /* active crash pulse */
    int      pulse_active;
    uint32_t pulse_start_ms;
    float    pulse_peak_g;
    float    pulse_ms;
    uint32_t crash_end_ms;  /* when the impact pulse ended            */
    uint8_t  airbag_lamp;   /* frontal airbag warning lamp, per scenario */
    uint32_t rng;
} vehicle_t;

const char *scenario_name(int id);
void vehicle_init(vehicle_t *v, uint32_t seed);
void vehicle_set_scenario(vehicle_t *v, scenario_id_t id);
/* Override the airbag warning lamp for the current scenario (each scenario
 * sets its own; rear-end has it on). Call after vehicle_set_scenario(). */
void vehicle_set_airbag_lamp(vehicle_t *v, int on);
/* Advance 10 ms and produce the sample for the new time. */
void vehicle_step(vehicle_t *v, edr_sample_t *out);

/* Vehicle constants of the lateral model (also used by the dashboard). */
#define AMBER_WHEELBASE_M     2.7f
#define AMBER_STEER_RATIO     15.0f
#define AMBER_TYRE_MU         1.0f

/* Scenario timing (for tests and the dashboard). Returns ms from scenario
 * start to impact, or 0 for scenarios without an impact. */
uint32_t scenario_impact_ms(scenario_id_t id);

#endif
