/* Trigger conformance matrix: synthetic pulses and the scripted scenarios,
 * fed sample by sample through the real recorder (recorder_feed and
 * recorder_commit), with the expected Part 563 outcome for each. Prints a
 * markdown table of verdicts (docs/part563-mapping.md carries a copy).
 *
 * SPDX-License-Identifier: Apache-2.0 */
#include "check.h"
#include "edr_store.h"
#include "recorder.h"
#include "scenario.h"

#include <math.h>

#define PI_F 3.14159265f

typedef enum { P_CONST, P_HALF_SINE, P_SCENARIO } pulse_kind_t;

typedef struct {
    const char   *name;
    pulse_kind_t  kind;
    float         dv_kmh;     /* signed: negative = slowing (frontal) */
    float         len_ms;     /* pulse length */
    float         g;          /* P_CONST with dv_kmh == 0: this acceleration */
    scenario_id_t scn;        /* P_SCENARIO */
    int           want_trigger;
    int           want_lock;
} case_t;

static const case_t CASES[] = {
    { "8.5 km/h in 150 ms (constant)",         P_CONST,     -8.5f,  150, 0, 0, 1, 0 },
    { "Rear impact, +15 km/h in 100 ms",       P_HALF_SINE, +15.0f, 100, 0, 0, 1, 0 },
    { "Frontal, 24 km/h in 100 ms",            P_HALF_SINE, -24.0f, 100, 0, 0, 1, 0 },
    /* just over the 25 km/h lock threshold: exactly 25.0 would depend on the
     * last bit of float rounding in each platform's sinf() */
    { "Frontal, 25.1 km/h in 100 ms",          P_HALF_SINE, -25.1f, 100, 0, 0, 1, 1 },
    { "7.5 km/h in 150 ms (constant)",         P_CONST,     -7.5f,  150, 0, 0, 0, 0 },
    { "10 km/h spread over 400 ms",            P_HALF_SINE, -10.0f, 400, 0, 0, 0, 0 },
    { "Curb strike, 10 g for 20 ms",           P_CONST,     0,      20, -10.0f, 0, 0, 0 },
    { "1.0 g braking for 3 s",                 P_CONST,     0,    3000, -1.0f, 0, 0, 0 },
    { "Scenario frontal (38 km/h)",            P_SCENARIO,  0, 0, 0, SCN_FRONTAL,    1, 1 },
    { "Scenario rear-end (17 km/h)",           P_SCENARIO,  0, 0, 0, SCN_REAR_END,   1, 0 },
    { "Scenario hard-brake (0.85 g)",          P_SCENARIO,  0, 0, 0, SCN_HARD_BRAKE, 0, 0 },
    { "Scenario pothole (4 g jolt)",           P_SCENARIO,  0, 0, 0, SCN_POTHOLE,    0, 0 },
    { "Scenario highway",                      P_SCENARIO,  0, 0, 0, SCN_HIGHWAY,    0, 0 },
};
#define N_CASES (sizeof CASES / sizeof CASES[0])

#define WARM_SAMPLES  2100   /* 21 s of steady driving fills both windows */
#define TAIL_SAMPLES  100    /* 1 s after the pulse: phase 2 lands by 300 ms */

static recorder_t rec;
static edr_record_t last;

typedef struct {
    int      triggered, locked, phases_ok;
    uint32_t onset_ms;       /* first sample of the synthetic pulse */
    float    dv_target;
} result_t;

/* acceleration (g) for sample i of a synthetic pulse of n samples */
static float pulse_g(const case_t *c, int i, int n)
{
    if (c->kind == P_CONST) {
        if (c->dv_kmh == 0.0f)
            return c->g;
        return c->dv_kmh / (float)n / (AMBER_G * (AMBER_SAMPLE_MS / 1000.0f) * 3.6f);
    }
    /* half-sine sampled at 10 ms, scaled so that the sampled increments add
     * up to the stated delta-V (the sampled sum of a half-sine is slightly
     * less than its integral) */
    float sum = 0.0f;
    for (int k = 1; k < n; k++)
        sum += sinf(PI_F * (float)k / (float)n);
    float peak = c->dv_kmh / (sum * AMBER_G * (AMBER_SAMPLE_MS / 1000.0f) * 3.6f);
    return peak * sinf(PI_F * (float)i / (float)n);
}

static void feed(result_t *res, const edr_sample_t *s)
{
    int phase = recorder_feed(&rec, s);
    if (!phase)
        return;
    if (phase == EDR_PHASE_PRE)
        res->triggered = 1;
    if (recorder_commit(&rec) != 0) {
        res->phases_ok = 0;
        return;
    }
    if (phase == EDR_PHASE_FULL) {
        last = rec.rec;
        res->locked |= (last.flags & EDR_FLAG_LOCKED) != 0;
        res->phases_ok++;
    }
}

static void run_case(int idx, const case_t *c, result_t *res)
{
    char dir[256];
    char name[32];
    snprintf(name, sizeof name, "trigger_matrix_%d", idx);
    test_tmpdir(dir, sizeof dir, name);
    memset(res, 0, sizeof *res);
    CHECK(recorder_open(&rec, dir, 1) == 0);

    if (c->kind == P_SCENARIO) {
        vehicle_t v;
        vehicle_init(&v, 21);
        vehicle_set_scenario(&v, SCN_HIGHWAY);
        for (int i = 0; i < WARM_SAMPLES; i++) {
            edr_sample_t s;
            vehicle_step(&v, &s);
            feed(res, &s);
        }
        vehicle_set_scenario(&v, c->scn);
        for (int i = 0; i < 15 * 100; i++) {
            edr_sample_t s;
            vehicle_step(&v, &s);
            feed(res, &s);
        }
        return;
    }

    int n = (int)(c->len_ms / AMBER_SAMPLE_MS);
    float speed = 80.0f;
    uint32_t t = 0;
    for (int i = 0; i < WARM_SAMPLES + n + TAIL_SAMPLES; i++) {
        edr_sample_t s = { .t_ms = t, .belt_driver = 1 };
        int p = i - WARM_SAMPLES;
        if (p == 0)
            res->onset_ms = t;
        s.accel_long_g = (p >= 0 && p < n) ? pulse_g(c, p, n) : 0.0f;
        speed += edr_dv_increment_kmh(s.accel_long_g);
        s.speed_kmh = speed;
        feed(res, &s);
        t += AMBER_SAMPLE_MS;
    }
    res->dv_target = c->dv_kmh;
}

static const char *verdict(int trig, int lock)
{
    if (!trig)
        return "no trigger";
    return lock ? "triggers, locked" : "triggers, not locked";
}

int main(void)
{
    static result_t res[N_CASES];
    int pass_all = 1;

    for (int i = 0; i < (int)N_CASES; i++) {
        const case_t *c = &CASES[i];
        result_t *r = &res[i];
        run_case(i, c, r);
        int ok = r->triggered == c->want_trigger && r->locked == c->want_lock &&
                 (!c->want_trigger || r->phases_ok == 1);
        CHECK_MSG(ok, "%s: %s, want %s", c->name, verdict(r->triggered, r->locked),
                  verdict(c->want_trigger, c->want_lock));
        pass_all &= ok;

        /* For triggered synthetic pulses: time zero at the pulse onset (the
         * 20 ms interval that completes on the first or second pulse sample),
         * both windows ending there, and the maximum delta-V as fed. */
        if (c->kind != P_SCENARIO && r->triggered && r->phases_ok) {
            CHECK_MSG(last.time_zero_ms + 20 >= r->onset_ms && last.time_zero_ms <= r->onset_ms,
                      "%s: time zero %u, pulse from %u", c->name, last.time_zero_ms, r->onset_ms);
            CHECK(last.pre[last.n_pre - 1].t_ms == last.time_zero_ms);
            CHECK(last.pre10[last.n_pre10 - 1].t_ms == last.time_zero_ms);
            CHECK(last.n_pre10 == EDR_PRE10_SAMPLES && last.n_pre == EDR_PRE_SAMPLES);
            CHECK_MSG(fabsf(last.max_dv_kmh - r->dv_target) <= 0.1f * fabsf(r->dv_target),
                      "%s: max dV %.2f", c->name, last.max_dv_kmh);
            CHECK_MSG(last.max_dv_time_ms <= (uint32_t)c->len_ms + 20,
                      "%s: max dV at %u ms", c->name, last.max_dv_time_ms);
        }
    }

    printf("\n| Case | Expected | Result | Verdict |\n|---|---|---|---|\n");
    for (int i = 0; i < (int)N_CASES; i++) {
        const case_t *c = &CASES[i];
        const result_t *r = &res[i];
        int ok = r->triggered == c->want_trigger && r->locked == c->want_lock;
        printf("| %s | %s | %s | %s |\n", c->name, verdict(c->want_trigger, c->want_lock),
               verdict(r->triggered, r->locked), ok ? "pass" : "FAIL");
    }
    printf("\n%s: %d cases\n", pass_all ? "Trigger matrix passed" : "Trigger matrix FAILED",
           (int)N_CASES);
    CHECK_DONE();
}
