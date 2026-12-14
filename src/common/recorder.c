/* Amber - recorder state machine.  SPDX-License-Identifier: Apache-2.0 */
#include "recorder.h"

#include <math.h>
#include <stdio.h>
#include <string.h>
#include "edr_store.h"
#include "platform.h"

int recorder_open(recorder_t *r, const char *dir, uint32_t ignition_cycle)
{
    memset(r, 0, sizeof(*r));
    snprintf(r->dir, sizeof r->dir, "%s", dir);
    ringbuf_init(&r->rb);
    ringbuf_init(&r->slow);
    crash_detect_init(&r->cd);
    r->ignition_cycle = ignition_cycle;
    r->next_seq = 1;

    int rc = edr_key_load_or_create(dir, r->sk, r->pk);
    if (rc != 0)
        return rc;

    /* continue the hash chain from the newest committed record */
    static uint32_t seqs[EDR_MAX_RECORDS];
    int n = edr_store_scan(dir, seqs, EDR_MAX_RECORDS);
    if (n > 0) {
        char path[512];
        static edr_record_t last;
        edr_store_path(dir, seqs[n - 1], EDR_PHASE_FULL, path, sizeof path);
        if (edr_store_load(path, &last) != EDR_OK)
            edr_store_path(dir, seqs[n - 1], EDR_PHASE_PRE, path, sizeof path);
        if (edr_store_load(path, &last) == EDR_OK)
            memcpy(r->last_hash, last.hash, 32);
        r->next_seq = seqs[n - 1] + 1;
        r->st.last_seq = seqs[n - 1];
    }
    r->st.state = REC_STATE_ARMED;
    return 0;
}

static void finalize(recorder_t *r)
{
    edr_record_t *e = &r->rec;
    float best = 0.0f;
    uint32_t best_i = 0;
    for (uint32_t i = 0; i < e->n_dv; i++) {
        if (fabsf(e->dv_kmh[i]) > fabsf(best)) {
            best = e->dv_kmh[i];
            best_i = i;
        }
    }
    e->max_dv_kmh = best;
    e->max_dv_time_ms = best_i * AMBER_SAMPLE_MS;
    if (fabsf(best) >= EDR_AIRBAG_DV_KMH)
        e->flags |= EDR_FLAG_AIRBAG | EDR_FLAG_LOCKED;
}

static void note_sample(recorder_t *r, const edr_sample_t *s)
{
    ringbuf_push(&r->rb, s);
    if (r->slow_div++ % EDR_PRE10_STRIDE == 0)
        ringbuf_push(&r->slow, s);
}

int recorder_feed(recorder_t *r, const edr_sample_t *s)
{
    r->st.samples_seen++;

    switch (r->st.state) {
    case REC_STATE_ARMED: {
        note_sample(r, s);
        int fired = crash_detect_feed(&r->cd, s);
        if (r->holdoff) {
            r->holdoff--;
            return 0;
        }
        if (!fired)
            return 0;

        /* Before the ring freeze, so the phase-1 deadline covers freeze, seal, and fsync. */
        r->phase1_t0_ns = plat_now_ns();

        edr_record_t *e = &r->rec;
        edr_record_init(e, r->next_seq, r->last_hash);
        e->ignition_cycle = r->ignition_cycle;
        e->flags |= EDR_FLAG_PRE;
        e->n_pre = ringbuf_last(&r->rb, e->pre, EDR_PRE_SAMPLES);
        e->n_pre10 = ringbuf_last(&r->slow, e->pre10, EDR_PRE10_SAMPLES);

        float inc[EDR_TRIGGER_SAMPLES];
        uint32_t t0;
        uint32_t n = crash_detect_window(&r->cd, inc, &t0);
        float cum = 0.0f;
        for (uint32_t i = 0; i < n && i < EDR_DV_POINTS; i++) {
            cum += inc[i];
            e->dv_kmh[i] = cum;
        }
        e->time_zero_ms = t0;
        r->dv_n = n;
        e->n_dv = n;
        finalize(r);
        r->st.events++;
        r->commit_phase = EDR_PHASE_PRE;
        r->st.state = REC_STATE_COMMITTING;
        return EDR_PHASE_PRE;
    }
    case REC_STATE_CAPTURING: {
        note_sample(r, s);
        edr_record_t *e = &r->rec;
        e->dv_kmh[r->dv_n] = e->dv_kmh[r->dv_n - 1] + edr_dv_increment_kmh(s->accel_long_g);
        r->dv_n++;
        e->n_dv = r->dv_n;
        if (r->dv_n == EDR_DV_POINTS) {
            finalize(r);
            r->commit_phase = EDR_PHASE_FULL;
            r->st.state = REC_STATE_COMMITTING;
            return EDR_PHASE_FULL;
        }
        return 0;
    }
    default:
        return 0;   /* COMMITTING: caller owns the record until it commits */
    }
}

int recorder_commit(recorder_t *r)
{
    int phase = r->commit_phase;
    if (phase == EDR_PHASE_PRE)
        r->rec.flags = (r->rec.flags & ~EDR_FLAG_FULL) | EDR_FLAG_PRE;
    else
        r->rec.flags = (r->rec.flags & ~EDR_FLAG_PRE) | EDR_FLAG_FULL;

    edr_record_seal(&r->rec, r->sk, r->pk);
    int rc = edr_store_commit(r->dir, &r->rec);
    if (rc != 0) {
        r->st.commits_failed++;
        crash_detect_init(&r->cd);
        r->holdoff = RECORDER_HOLDOFF_SAMPLES;
        r->st.state = REC_STATE_ARMED;
        return rc;
    }

    memcpy(r->last_hash, r->rec.hash, 32);
    r->st.last_seq = r->rec.seq;
    /* The number is used once event_N_pre.edr exists, so a later failure of
     * phase 2 must not make the next event try N again (EEXIST). */
    r->next_seq = r->rec.seq + 1;
    if (phase == EDR_PHASE_PRE) {
        /* Phase 2 chains to the file just written. Keep the frozen pre-crash
         * samples and keep accumulating delta-V. */
        memcpy(r->rec.prev_hash, r->rec.hash, 32);
        r->rec.flags = (r->rec.flags & ~EDR_FLAG_PRE) | EDR_FLAG_FULL;
        memset(r->rec.hash, 0, sizeof r->rec.hash);
        memset(r->rec.sig, 0, sizeof r->rec.sig);
        r->st.state = REC_STATE_CAPTURING;
        return 0;
    }

    crash_detect_init(&r->cd);
    r->holdoff = RECORDER_HOLDOFF_SAMPLES;
    r->st.state = REC_STATE_ARMED;
    return 0;
}
