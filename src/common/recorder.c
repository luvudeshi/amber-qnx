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

/* Copy samples from the history, oldest first: the newest one is `skip`
 * samples before the newest in the ring, the others `stride` apart. */
static uint32_t hist_copy(const recorder_t *r, uint32_t skip, uint32_t stride,
                          edr_sample_t *out, uint32_t max)
{
    if (r->hist_count <= skip)
        return 0;
    uint32_t n = (r->hist_count - 1 - skip) / stride + 1;
    if (n > max)
        n = max;
    for (uint32_t j = 0; j < n; j++) {
        uint32_t ago = skip + stride * j;   /* 0 = newest */
        uint32_t i = (r->hist_head + RECORDER_HIST - 1 - ago) % RECORDER_HIST;
        out[n - 1 - j] = r->hist[i];
    }
    return n;
}

/* Part 563 end of event: the first point after the onset where the delta-V
 * over 20 ms is 0.8 km/h or less (the onset is dv[0] -> dv[2]). */
static void find_end_of_event(recorder_t *r, uint32_t from)
{
    for (uint32_t k = from < 3 ? 3 : from; !r->eoe_i && k < r->dv_n; k++)
        if (crash_detect_event_ended(r->dv[k] - r->dv[k - 2]))
            r->eoe_i = k;
}

/* Points needed before phase 2: the 26 stored ones, and the maximum delta-V
 * window, 0 to 300 ms or end of event + 30 ms, whichever is shorter. */
static uint32_t dv_window_end(const recorder_t *r)
{
    uint32_t end = RECORDER_DV_MAX - 1;
    if (r->eoe_i && r->eoe_i + EDR_EOE_TAIL_MS / AMBER_SAMPLE_MS < end)
        end = r->eoe_i + EDR_EOE_TAIL_MS / AMBER_SAMPLE_MS;
    return end;
}

static void store_dv(recorder_t *r)
{
    edr_record_t *e = &r->rec;
    uint32_t n = r->dv_n < EDR_DV_POINTS ? r->dv_n : EDR_DV_POINTS;
    memcpy(e->dv_kmh, r->dv, n * sizeof(float));
    e->n_dv = n;
}

static void finalize(recorder_t *r)
{
    edr_record_t *e = &r->rec;
    uint32_t end = dv_window_end(r);
    if (end > r->dv_n - 1)
        end = r->dv_n - 1;
    float best = 0.0f;
    uint32_t best_i = 0;
    for (uint32_t i = 0; i <= end; i++) {
        if (fabsf(r->dv[i]) > fabsf(best)) {
            best = r->dv[i];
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
    r->hist[r->hist_head] = *s;
    r->hist_head = (r->hist_head + 1) % RECORDER_HIST;
    if (r->hist_count < RECORDER_HIST)
        r->hist_count++;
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

        /* Time zero is `back` samples before this one: both pre-crash windows
         * end exactly at time zero, and the samples after it are delta-V. */
        float inc[CD_TZ_MAX_BACK];
        uint32_t t0;
        uint32_t back = crash_detect_window(&r->cd, inc, &t0);
        e->n_pre = hist_copy(r, back, 1, e->pre, EDR_PRE_SAMPLES);
        e->n_pre10 = hist_copy(r, back, EDR_PRE10_STRIDE, e->pre10, EDR_PRE10_SAMPLES);
        e->time_zero_ms = t0;

        r->dv[0] = 0.0f;
        for (uint32_t i = 0; i < back; i++)
            r->dv[i + 1] = r->dv[i] + inc[i];
        r->dv_n = back + 1;
        r->eoe_i = 0;
        find_end_of_event(r, 3);
        store_dv(r);
        finalize(r);
        r->st.events++;
        r->commit_phase = EDR_PHASE_PRE;
        r->st.state = REC_STATE_COMMITTING;
        return EDR_PHASE_PRE;
    }
    case REC_STATE_CAPTURING: {
        note_sample(r, s);
        uint32_t k = r->dv_n++;
        r->dv[k] = r->dv[k - 1] + edr_dv_increment_kmh(s->accel_long_g);
        find_end_of_event(r, k);
        store_dv(r);
        uint32_t need = dv_window_end(r) + 1;
        if (need < EDR_DV_POINTS)
            need = EDR_DV_POINTS;
        if (r->dv_n >= need) {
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
