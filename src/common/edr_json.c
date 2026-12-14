/* Amber - edr-verify JSON writer.  SPDX-License-Identifier: Apache-2.0 */
#include "edr_json.h"

#include <math.h>
#include <string.h>
#include "edr_store.h"

void edr_json_str(FILE *f, const char *s)
{
    fputc('"', f);
    for (const unsigned char *p = (const unsigned char *)s; *p; p++) {
        if (*p == '"' || *p == '\\')
            fprintf(f, "\\%c", *p);
        else if (*p < 0x20 || *p == 0x7f)
            fprintf(f, "\\u%04x", *p);
        else
            fputc(*p, f);
    }
    fputc('"', f);
}

void edr_json_num(FILE *f, double v, int decimals)
{
    if (isfinite(v))
        fprintf(f, "%.*f", decimals, v);
    else
        fputs("null", f);
}

static uint32_t clamp(uint32_t n, uint32_t max)
{
    return n < max ? n : max;
}

int edr_json_time_to_deploy_ms(const edr_record_t *r)
{
    uint32_t n = clamp(r->n_dv, EDR_DV_POINTS);
    for (uint32_t i = 0; i < n; i++)
        if (isfinite(r->dv_kmh[i]) && fabsf(r->dv_kmh[i]) >= EDR_AIRBAG_DV_KMH)
            return (int)(i * AMBER_SAMPLE_MS);
    return -1;
}

static const char *tf(int b)
{
    return b ? "true" : "false";
}

/* All the per-sample fields of n samples, as parallel arrays. */
static void samples(FILE *f, const char *name, const edr_sample_t *s, uint32_t n)
{
#define SERIES(key, fmt_one) do { \
        fprintf(f, ",\"%s\":[", key); \
        for (uint32_t i = 0; i < n; i++) { if (i) fputc(',', f); fmt_one; } \
        fputc(']', f); } while (0)
    fprintf(f, ",\"%s\":{\"n\":%u", name, n);
    SERIES("t_ms", fprintf(f, "%u", s[i].t_ms));
    SERIES("speed_kmh", edr_json_num(f, s[i].speed_kmh, 2));
    SERIES("accel_long_g", edr_json_num(f, s[i].accel_long_g, 3));
    SERIES("accel_lat_g", edr_json_num(f, s[i].accel_lat_g, 3));
    SERIES("throttle_pct", edr_json_num(f, s[i].throttle_pct, 1));
    SERIES("steering_deg", edr_json_num(f, s[i].steering_deg, 1));
    SERIES("brake_on", fprintf(f, "%u", s[i].brake_on));
    SERIES("belt_driver", fprintf(f, "%u", s[i].belt_driver));
    SERIES("abs_active", fprintf(f, "%u", s[i].abs_active));
    SERIES("airbag_lamp", fprintf(f, "%u", s[i].airbag_lamp));
    fputc('}', f);
#undef SERIES
}

static void body(FILE *f, const edr_record_t *r)
{
    char h[65], ph[65], dh[65], pk[65];
    edr_hex(r->hash, 32, h);
    edr_hex(r->prev_hash, 32, ph);
    edr_hex(r->data_hash, 32, dh);
    edr_hex(r->signer_pub, 32, pk);
    fprintf(f, ",\"version\":%u,\"event_type\":%u,\"locked\":%s,\"airbag\":%s,"
            "\"complete_file\":%s,\"ignition_cycle\":%u,\"time_zero_ms\":%u,\"max_dv_kmh\":",
            r->version, r->event_type, tf(r->flags & EDR_FLAG_LOCKED),
            tf(r->flags & EDR_FLAG_AIRBAG), tf(r->flags & EDR_FLAG_FULL),
            r->ignition_cycle, r->time_zero_ms);
    edr_json_num(f, r->max_dv_kmh, 2);
    fprintf(f, ",\"max_dv_time_ms\":%u,\"time_to_deploy_ms\":", r->max_dv_time_ms);
    int ttd = edr_json_time_to_deploy_ms(r);
    if (ttd >= 0)
        fprintf(f, "%d", ttd);
    else
        fputs("null", f);
    fprintf(f, ",\"hash\":\"%s\",\"prev_hash\":\"%s\",\"data_hash\":\"%s\",\"signer\":\"%s\"",
            h, ph, dh, pk);

    uint32_t n_dv = clamp(r->n_dv, EDR_DV_POINTS);
    fputs(",\"dv_kmh\":[", f);
    for (uint32_t i = 0; i < n_dv; i++) {
        if (i)
            fputc(',', f);
        edr_json_num(f, r->dv_kmh[i], 2);
    }
    fputc(']', f);
    samples(f, "pre", r->pre, clamp(r->n_pre, EDR_PRE_SAMPLES));
    samples(f, "pre10", r->pre10, clamp(r->n_pre10, EDR_PRE10_SAMPLES));
}

void edr_json_entry(FILE *f, uint32_t seq, const char *path, const edr_record_t *r,
                    edr_status_t st)
{
    const char *base = strrchr(path, '/') ? strrchr(path, '/') + 1 : path;
    uint32_t s;
    int phase = 0;
    if (edr_store_parse_name(base, &s, &phase) != 0)
        phase = r && (r->flags & EDR_FLAG_FULL) ? EDR_PHASE_FULL : EDR_PHASE_PRE;
    fprintf(f, "{\"seq\":%u,\"phase\":\"%s\",\"file\":", seq,
            phase == EDR_PHASE_FULL ? "full" : "pre");
    edr_json_str(f, base);
    fputs(",\"status\":", f);
    edr_json_str(f, edr_status_str(st));
    fprintf(f, ",\"ok\":%s,\"erased\":%s", tf(EDR_STATUS_GOOD(st)), tf(st == EDR_ERASED));
    /* the body only when the file is a record of this format at all */
    if (r && st != EDR_ERR_MAGIC && st != EDR_ERR_VERSION)
        body(f, r);
    fputc('}', f);
}

struct json_ctx {
    FILE *f;
    int first;
};

static void entry_cb(void *ctx, uint32_t seq, const char *path, const edr_record_t *r,
                     edr_status_t st)
{
    struct json_ctx *c = ctx;
    if (!c->first)
        fputc(',', c->f);
    c->first = 0;
    edr_json_entry(c->f, seq, path, r, st);
}

int edr_json_verify(FILE *f, const char *dir, const uint8_t *pin, int require_key,
                    int tmp_removed)
{
    struct json_ctx c = { f, 1 };
    fputs("{\"dir\":", f);
    edr_json_str(f, dir);
    fprintf(f, ",\"tmp_removed\":%d,\"key_pinned\":%s,\"key_required\":%s,\"records\":[",
            tmp_removed, tf(pin != NULL), tf(require_key));
    int failures = edr_store_verify_all(dir, pin, entry_cb, &c);
    fputc(']', f);
    if (require_key && !pin && strcmp(edr_store_classify(dir, 0), "absent") != 0) {
        failures++;
        fputs(",\"error\":", f);
        edr_json_str(f, "no pinned key: records were checked only against the key inside them");
    }
    fprintf(f, ",\"failures\":%d,\"outcome\":\"%s\"}\n", failures,
            edr_store_classify(dir, failures));
    return failures;
}

void edr_json_error(FILE *f, const char *dir, const char *error)
{
    fputs("{\"dir\":", f);
    edr_json_str(f, dir);
    fputs(",\"error\":", f);
    edr_json_str(f, error);
    fputs(",\"records\":[],\"failures\":1,\"outcome\":\"corrupt\"}\n", f);
}
