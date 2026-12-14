/* End to end on the host: scenario -> recorder -> committed, verified record
 * with the right Part 563 content.  SPDX-License-Identifier: Apache-2.0 */
#include "check.h"
#include "edr_store.h"
#include "recorder.h"
#include "scenario.h"

#include <math.h>
#include <sys/stat.h>

static recorder_t rec;
static recorder_t rec_cut;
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
    CHECK(run(dir, SCN_FRONTAL, 12) == 2);     /* phase 1 at the trigger, phase 2 after 250 ms */
    CHECK(run(dir, SCN_REAR_END, 12) == 2);

    CHECK(edr_store_verify_all(dir, rec.pk, NULL, NULL) == 0);

    /* frontal phase 1: frozen at the trigger, no dependence on the pulse surviving */
    static edr_record_t pre;
    edr_store_path(dir, 1, EDR_PHASE_PRE, path, sizeof path);
    CHECK(edr_store_load(path, &pre) == EDR_OK);
    CHECK(pre.flags & EDR_FLAG_PRE);
    CHECK(pre.n_pre == EDR_PRE_SAMPLES);
    CHECK(pre.n_pre10 == EDR_PRE10_SAMPLES);
    /* Phase 1 holds the delta-V points from time zero up to the trigger. */
    CHECK_MSG(pre.n_dv >= 2 && pre.n_dv <= CD_TZ_MAX_BACK + 1, "phase 1 n_dv %u", pre.n_dv);
    CHECK(pre.dv_kmh[0] == 0.0f);
    /* The 5 s window sits inside one scenario, so it is 100 Hz with no holes.
     * The 20 s window spans scenario restarts, which reset sim time. */
    CHECK(pre.pre[EDR_PRE_SAMPLES - 1].t_ms - pre.pre[0].t_ms
          == (EDR_PRE_SAMPLES - 1) * AMBER_SAMPLE_MS);
    /* Both pre-crash windows end exactly at time zero, which is at the onset
     * of the impact pulse (sample 7500 ms is the pulse's first sample), not at
     * the start of a 150 ms window that reaches back into the braking. */
    CHECK_MSG(pre.time_zero_ms >= 7480 && pre.time_zero_ms <= 7500, "time zero %u", pre.time_zero_ms);
    CHECK(pre.pre[pre.n_pre - 1].t_ms == pre.time_zero_ms);
    CHECK(pre.pre10[pre.n_pre10 - 1].t_ms == pre.time_zero_ms);

    /* frontal phase 2: full pulse, locked airbag event, chained to phase 1 */
    edr_store_path(dir, 1, EDR_PHASE_FULL, path, sizeof path);
    CHECK(edr_store_load(path, &r) == EDR_OK);
    CHECK(r.seq == 1 && r.ignition_cycle == 17);
    CHECK(r.flags & EDR_FLAG_FULL);
    CHECK(memcmp(r.prev_hash, pre.hash, 32) == 0);
    CHECK(r.n_pre == EDR_PRE_SAMPLES);
    CHECK(r.n_pre10 == EDR_PRE10_SAMPLES);
    CHECK(r.n_dv == EDR_DV_POINTS);
    /* The simulated impact is 38 km/h over 110 ms: the maximum is that, at the
     * end of the pulse, not pre-impact braking added on at the 250 ms end. */
    CHECK_MSG(fabsf(r.max_dv_kmh + 38.0f) <= 3.8f, "frontal max dV %.2f", r.max_dv_kmh);
    CHECK_MSG(r.max_dv_time_ms >= 100 && r.max_dv_time_ms <= 130, "frontal max dV at %u ms",
              r.max_dv_time_ms);
    CHECK(r.time_zero_ms == pre.time_zero_ms);
    CHECK(r.dv_kmh[0] == 0.0f);
    for (uint32_t k = 0; k < r.n_dv && r.time_zero_ms + k * AMBER_SAMPLE_MS <= 7500; k++)
        CHECK_MSG(fabsf(r.dv_kmh[k]) < 0.5f, "dV %.2f km/h at %u ms, before the pulse",
                  r.dv_kmh[k], k * AMBER_SAMPLE_MS);
    CHECK(r.pre10[r.n_pre10 - 1].t_ms == r.time_zero_ms);
    CHECK(r.pre[r.n_pre - 1 - 100].airbag_lamp == 0);       /* lamp off at -1.0 s */
    CHECK(r.flags & EDR_FLAG_LOCKED);
    CHECK(r.pre[EDR_PRE_SAMPLES - 1].brake_on == 1);       /* braking at impact */
    CHECK(r.pre[EDR_PRE_SAMPLES - 1].steering_deg > 10.0f); /* evasive steer    */
    CHECK(r.pre[0].belt_driver == 1);
    for (int i = 1; i < EDR_DV_POINTS; i++)                 /* dV monotonic down */
        CHECK(r.dv_kmh[i] <= r.dv_kmh[i - 1] + 0.5f);

    /* rear-end phase 1 chains to the frontal phase 2; its phase 2 is not locked */
    static edr_record_t r2, rear_pre;
    edr_store_path(dir, 2, EDR_PHASE_PRE, path, sizeof path);
    CHECK(edr_store_load(path, &rear_pre) == EDR_OK);
    CHECK(memcmp(rear_pre.prev_hash, r.hash, 32) == 0);
    edr_store_path(dir, 2, EDR_PHASE_FULL, path, sizeof path);
    CHECK(edr_store_load(path, &r2) == EDR_OK);
    CHECK(memcmp(r2.prev_hash, rear_pre.hash, 32) == 0);
    CHECK(!(r2.flags & EDR_FLAG_LOCKED));
    CHECK(r2.pre[0].belt_driver == 0);
    CHECK(r2.pre[r2.n_pre - 1 - 100].t_ms == r2.time_zero_ms - 1000);
    CHECK(r2.pre[r2.n_pre - 1 - 100].airbag_lamp == 1);     /* lamp on at -1.0 s */
    CHECK_MSG(fabsf(r2.max_dv_kmh + 17.0f) <= 1.7f, "rear-end max dV %.2f", r2.max_dv_kmh);
    CHECK_MSG(r2.max_dv_time_ms >= 80 && r2.max_dv_time_ms <= 110, "rear-end max dV at %u ms",
              r2.max_dv_time_ms);

    /* reopening continues the chain at seq 3, from the newest full record */
    static recorder_t rec2;
    CHECK(recorder_open(&rec2, dir, 18) == 0);
    CHECK(rec2.next_seq == 3);
    CHECK(memcmp(rec2.last_hash, r2.hash, 32) == 0);

    /* Power cut at the trigger: rings are warm, phase 1 is durable, phase 2 never starts. */
    test_tmpdir(dir, sizeof dir, "pipeline_pre");
    CHECK(recorder_open(&rec_cut, dir, 3) == 0);
    vehicle_t cut;
    vehicle_init(&cut, 11);
    vehicle_set_scenario(&cut, SCN_HIGHWAY);
    for (int i = 0; i < 20 * 100; i++) {
        edr_sample_t s;
        vehicle_step(&cut, &s);
        CHECK(recorder_feed(&rec_cut, &s) == 0);
    }
    vehicle_set_scenario(&cut, SCN_FRONTAL);
    int got_pre = 0;
    for (int i = 0; i < 12 * 100 && !got_pre; i++) {
        edr_sample_t s;
        vehicle_step(&cut, &s);
        int phase = recorder_feed(&rec_cut, &s);
        if (!phase)
            continue;
        CHECK(phase == EDR_PHASE_PRE);
        CHECK(recorder_commit(&rec_cut) == 0);
        got_pre = 1;
    }
    CHECK(got_pre == 1);
    CHECK(edr_store_verify_all(dir, rec_cut.pk, NULL, NULL) == 0);
    edr_store_path(dir, rec_cut.rec.seq, EDR_PHASE_PRE, path, sizeof path);
    CHECK(access(path, F_OK) == 0);
    edr_store_path(dir, rec_cut.rec.seq, EDR_PHASE_FULL, path, sizeof path);
    CHECK(access(path, F_OK) != 0);

    /* A later boot continues the chain from the pre file when phase 2 never landed. */
    static edr_record_t cut_pre;
    static recorder_t rec_resume;
    edr_store_path(dir, rec_cut.rec.seq, EDR_PHASE_PRE, path, sizeof path);
    CHECK(edr_store_load(path, &cut_pre) == EDR_OK);
    /* One vehicle clock for the whole 20 s, so the 10 Hz samples are 100 ms apart. */
    CHECK(cut_pre.n_pre10 == EDR_PRE10_SAMPLES);
    for (uint32_t i = 1; i < cut_pre.n_pre10; i++)
        CHECK(cut_pre.pre10[i].t_ms == cut_pre.pre10[i - 1].t_ms + (1000u / EDR_PRE10_HZ));
    /* the 10 Hz window is -19.9 s to time zero exactly */
    CHECK(cut_pre.pre10[EDR_PRE10_SAMPLES - 1].t_ms == cut_pre.time_zero_ms);
    CHECK(cut_pre.pre10[0].t_ms == cut_pre.time_zero_ms - 19900);
    CHECK(cut_pre.pre[EDR_PRE_SAMPLES - 1].t_ms == cut_pre.time_zero_ms);
    CHECK(recorder_open(&rec_resume, dir, 4) == 0);
    CHECK(rec_resume.next_seq == cut_pre.seq + 1);
    CHECK(memcmp(rec_resume.last_hash, cut_pre.hash, 32) == 0);

    /* Phase 2 fails after phase 1 landed (store made read-only in between):
     * the next event must take the next number, not retry the used one. */
    test_tmpdir(dir, sizeof dir, "pipeline_p2fail");
    static recorder_t rec_p2;
    CHECK(recorder_open(&rec_p2, dir, 5) == 0);
    vehicle_t p2;
    vehicle_init(&p2, 13);
    int fails = 0, oks = 0;
    for (int round = 0; round < 2; round++) {
        vehicle_set_scenario(&p2, SCN_FRONTAL);
        for (int i = 0; i < 12 * 100; i++) {
            edr_sample_t s;
            vehicle_step(&p2, &s);
            int phase = recorder_feed(&rec_p2, &s);
            if (!phase)
                continue;
            if (round == 0 && phase == EDR_PHASE_FULL)
                CHECK(chmod(dir, 0555) == 0);
            int rc = recorder_commit(&rec_p2);
            if (round == 0 && phase == EDR_PHASE_FULL) {
                CHECK(chmod(dir, 0755) == 0);
                if (rc != 0)
                    fails++;
            } else if (rc == 0) {
                oks++;
            }
        }
    }
    CHECK(fails == 1);                 /* round 0 phase 2 refused */
    CHECK(oks == 3);                   /* round 0 phase 1, round 1 both phases */
    edr_store_path(dir, 2, EDR_PHASE_FULL, path, sizeof path);
    CHECK(access(path, F_OK) == 0);
    CHECK(edr_store_verify_all(dir, rec_p2.pk, NULL, NULL) == 0);
    CHECK_DONE();
}
