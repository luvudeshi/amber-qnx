/*
 * Amber - edr-verify: check every stored record and the hash chain.
 *
 *   edr-verify [-d dir] [-k pubkey] [-c] [-j]
 *     -d dir     record directory (default /data/edr)
 *     -k file    pin the recorder public key (default <dir>/pubkey if present)
 *     -c         clean: remove leftover .tmp files from interrupted commits
 *     -j         JSON output with full record contents (for host tools)
 *
 * Exit status: 0 if every record verified, 1 otherwise.
 * Runs at boot on the target (startup script) and on the host.
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include "edr_store.h"

static int json, first = 1;

static void print_json_record(const edr_record_t *r)
{
    char h[65], ph[65], pk[65];
    edr_hex(r->hash, 32, h);
    edr_hex(r->prev_hash, 32, ph);
    edr_hex(r->signer_pub, 32, pk);
    printf(",\"version\":%u,\"event_type\":%u,\"locked\":%s,\"airbag\":%s,"
           "\"ignition_cycle\":%u,\"time_zero_ms\":%u,\"max_dv_kmh\":%.2f,"
           "\"max_dv_time_ms\":%u,\"hash\":\"%s\",\"prev_hash\":\"%s\",\"signer\":\"%s\"",
           r->version, r->event_type, (r->flags & EDR_FLAG_LOCKED) ? "true" : "false",
           (r->flags & EDR_FLAG_AIRBAG) ? "true" : "false", r->ignition_cycle,
           r->time_zero_ms, r->max_dv_kmh, r->max_dv_time_ms, h, ph, pk);

    printf(",\"dv_kmh\":[");
    for (uint32_t i = 0; i < r->n_dv; i++)
        printf("%s%.2f", i ? "," : "", r->dv_kmh[i]);
    printf("]");

#define ARR(name, expr, fmt) do { \
        printf(",\"%s\":[", name); \
        for (uint32_t i = 0; i < r->n_pre; i++) printf("%s" fmt, i ? "," : "", expr); \
        printf("]"); } while (0)
    printf(",\"pre\":{");
    printf("\"n\":%u", r->n_pre);
    ARR("t_ms", r->pre[i].t_ms, "%u");
    ARR("speed_kmh", r->pre[i].speed_kmh, "%.2f");
    ARR("accel_long_g", r->pre[i].accel_long_g, "%.3f");
    ARR("accel_lat_g", r->pre[i].accel_lat_g, "%.3f");
    ARR("throttle_pct", r->pre[i].throttle_pct, "%.1f");
    ARR("steering_deg", r->pre[i].steering_deg, "%.1f");
    ARR("brake_on", r->pre[i].brake_on, "%u");
    ARR("belt_driver", r->pre[i].belt_driver, "%u");
    ARR("abs_active", r->pre[i].abs_active, "%u");
    printf("}");
#undef ARR
}

static void cb(void *ctx, uint32_t seq, const char *path, const edr_record_t *r,
               edr_status_t st)
{
    (void)ctx;
    const char *base = strrchr(path, '/') ? strrchr(path, '/') + 1 : path;
    if (json) {
        printf("%s{\"seq\":%u,\"file\":\"%s\",\"status\":\"%s\",\"ok\":%s",
               first ? "" : ",", seq, base, edr_status_str(st), st == EDR_OK ? "true" : "false");
        if (r)
            print_json_record(r);
        printf("}");
        first = 0;
        return;
    }
    if (st == EDR_OK && r)
        printf("%-18s PASS  max dV %7.1f km/h  %s\n", base, r->max_dv_kmh,
               (r->flags & EDR_FLAG_LOCKED) ? "locked (airbag)" : "");
    else
        printf("%-18s FAIL  %s\n", base, edr_status_str(st));
}

int main(int argc, char **argv)
{
    const char *dir = "/data/edr";
    const char *keyfile = NULL;
    int clean = 0, opt;
    while ((opt = getopt(argc, argv, "d:k:cj")) != -1) {
        switch (opt) {
        case 'd': dir = optarg; break;
        case 'k': keyfile = optarg; break;
        case 'c': clean = 1; break;
        case 'j': json = 1; break;
        default:
            fprintf(stderr, "usage: %s [-d dir] [-k pubkey] [-c] [-j]\n", argv[0]);
            return 2;
        }
    }

    int removed = clean ? edr_store_cleanup_tmp(dir) : 0;

    uint8_t pub[32];
    const uint8_t *pin = NULL;
    char def[512];
    snprintf(def, sizeof def, "%s/pubkey", dir);
    if (!keyfile && access(def, R_OK) == 0)
        keyfile = def;
    if (keyfile) {
        if (edr_pubkey_load(keyfile, pub) != 0) {
            fprintf(stderr, "edr-verify: cannot read key %s\n", keyfile);
            return 2;
        }
        pin = pub;
    }

    if (json)
        printf("{\"dir\":\"%s\",\"tmp_removed\":%d,\"key_pinned\":%s,\"records\":[",
               dir, removed, pin ? "true" : "false");
    else if (clean)
        printf("edr-verify: removed %d interrupted commit(s)\n", removed);

    int failures = edr_store_verify_all(dir, pin, cb, NULL);

    if (json)
        printf("],\"failures\":%d}\n", failures);
    else
        printf("edr-verify: %s (%d failure%s)\n", failures ? "FAILED" : "ALL RECORDS VERIFIED",
               failures, failures == 1 ? "" : "s");
    return failures ? 1 : 0;
}
