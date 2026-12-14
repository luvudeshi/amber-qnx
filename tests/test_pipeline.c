/* End to end on the host: scenario -> recorder -> committed, verified record
 * with the right Part 563 content.  SPDX-License-Identifier: Apache-2.0 */
#include "check.h"
#include "edr_store.h"
#include "recorder.h"
#include "scenario.h"

#include <math.h>

static recorder_t rec;
static edr_record_t r;

static int run(const char *dir, scenario_id_t id, int seconds)
{
    vehicle_t v;
    vehicle_init(&v, 7);
    vehicle_set_scenario(&v, id);
    int commits = 0;
    for (int i = 0; i < seconds * 100; i++) {
        edr_sample_t s;
        vehicle_step(&v, &s);
        if (recorder_feed(&rec, &s)) {
            CHECK(recorder_commit(&rec) == 0);
            commits++;
        }
    }
    (void)dir;
    return commits;
}

int main(void)
{
    char dir[256], path[512];
    test_tmpdir(dir, sizeof dir, "pipeline");
    CHECK(recorder_open(&rec, dir, 17) == 0);

    CHECK(run(dir, SCN_HIGHWAY, 12) == 0);
    CHECK(run(dir, SCN_HARD_BRAKE, 12) == 0);
    CHECK(run(dir, SCN_FRONTAL, 12) == 1);
    CHECK(run(dir, SCN_REAR_END, 12) == 1);

    CHECK(edr_store_verify_all(dir, rec.pk, NULL, NULL) == 0);

    /* frontal record: seq 1, full pre-crash buffer, locked airbag event */
    edr_store_path(dir, 1, path, sizeof path);
    CHECK(edr_store_load(path, &r) == EDR_OK);
    CHECK(r.seq == 1 && r.ignition_cycle == 17);
    CHECK(r.n_pre == EDR_PRE_SAMPLES);
    CHECK(r.n_dv == EDR_DV_POINTS);
    CHECK_MSG(r.max_dv_kmh < -36.0f && r.max_dv_kmh > -48.0f, "frontal max dV %.1f", r.max_dv_kmh);
    CHECK(r.flags & EDR_FLAG_LOCKED);
    CHECK(r.pre[EDR_PRE_SAMPLES - 1].brake_on == 1);       /* braking at impact */
    CHECK(r.pre[EDR_PRE_SAMPLES - 1].steering_deg > 10.0f); /* evasive steer    */
    CHECK(r.pre[0].belt_driver == 1);
    for (int i = 1; i < EDR_DV_POINTS; i++)                 /* dV monotonic down */
        CHECK(r.dv_kmh[i] <= r.dv_kmh[i - 1] + 0.5f);

    /* rear-end record: chained to the frontal one, not locked, belt off */
    static edr_record_t r2;
    edr_store_path(dir, 2, path, sizeof path);
    CHECK(edr_store_load(path, &r2) == EDR_OK);
    CHECK(memcmp(r2.prev_hash, r.hash, 32) == 0);
    CHECK(!(r2.flags & EDR_FLAG_LOCKED));
    CHECK(r2.pre[0].belt_driver == 0);
    CHECK_MSG(fabsf(r2.max_dv_kmh) > 17.0f && fabsf(r2.max_dv_kmh) < 25.0f, "rear-end max dV %.1f", r2.max_dv_kmh);

    /* reopening continues the chain at seq 3 */
    static recorder_t rec2;
    CHECK(recorder_open(&rec2, dir, 18) == 0);
    CHECK(rec2.next_seq == 3);
    CHECK(memcmp(rec2.last_hash, r2.hash, 32) == 0);
    CHECK_DONE();
}
