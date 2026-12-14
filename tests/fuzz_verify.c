/*
 * Amber - fuzzer for everything that reads a record file: edr_record_check
 * (with and without a pinned key), the store check (edr_store_verify_all,
 * edr_store_classify) and the edr-verify -j writer (src/common/edr_json.c).
 *
 * Each input is padded with zeros or truncated to EDR_RECORD_SIZE, then:
 *   - checked on its own, unpinned and pinned, and printed as a JSON entry;
 *   - written as event_000001_pre.edr in a store of its own;
 *   - written as event_000001_full.edr, its prev_hash set to chain to a valid
 *     event_000001_pre.edr, in a second store;
 *   - when it has the record magic, re-sealed with the store's key (so the
 *     checks get past the hash and signature) and checked again.
 * Every JSON document must parse, and a store or record that passes must be
 * consistent with what was written. Anything else aborts.
 *
 * Two builds:
 *   libFuzzer:  clang -fsanitize=fuzzer,address,undefined ... (make HOST=1 fuzz-libfuzzer)
 *   standalone: -DFUZZ_STANDALONE (make HOST=1 SAN=1 fuzz-smoke): replays the
 *               files given, built-in seeds, then deterministic mutations:
 *                 fuzz_verify [-n count] [-r seed] [file ...]
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "edr_json.h"
#include "edr_store.h"
#include "json_check.h"

#include <errno.h>
#include <fcntl.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

static char root[512], dir_pre[600], dir_full[600];
static uint8_t sk[64], pk[32];
static edr_record_t valid_pre, valid_full, in, tmp;
static int ready;

#define FAIL(...) do { fprintf(stderr, "fuzz_verify: "); fprintf(stderr, __VA_ARGS__); \
                       fputc('\n', stderr); abort(); } while (0)

static void write_file(const char *dir, const char *name, const void *buf, size_t n)
{
    char path[700];
    snprintf(path, sizeof path, "%s/%s", dir, name);
    unlink(path);
    int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0644);
    if (fd < 0 || write(fd, buf, n) != (ssize_t)n)
        FAIL("cannot write %s: %s", path, strerror(errno));
    close(fd);
}

static void remove_file(const char *dir, const char *name)
{
    char path[700];
    snprintf(path, sizeof path, "%s/%s", dir, name);
    unlink(path);
}

static void cleanup(void)
{
    remove_file(dir_pre, "event_000001_pre.edr");
    remove_file(dir_full, "event_000001_pre.edr");
    remove_file(dir_full, "event_000001_full.edr");
    rmdir(dir_pre);
    rmdir(dir_full);
    rmdir(root);
}

static void setup(void)
{
    const char *t = getenv("TMPDIR");
    snprintf(root, sizeof root, "%s/amber-fuzz-XXXXXX", t && *t ? t : "/tmp");
    if (!mkdtemp(root))
        FAIL("mkdtemp %s: %s", root, strerror(errno));
    snprintf(dir_pre, sizeof dir_pre, "%s/pre", root);
    snprintf(dir_full, sizeof dir_full, "%s/full", root);
    if (mkdir(dir_pre, 0755) != 0 || mkdir(dir_full, 0755) != 0)
        FAIL("mkdir: %s", strerror(errno));
    atexit(cleanup);

    uint8_t seed[32];
    for (int i = 0; i < 32; i++)
        seed[i] = (uint8_t)(0x5a ^ (i * 37));
    edr_keypair_from_seed(seed, sk, pk);

    /* a plausible phase-1 record and its phase-2 file */
    edr_record_init(&valid_pre, 1, NULL);
    valid_pre.flags = EDR_FLAG_PRE | EDR_FLAG_LOCKED | EDR_FLAG_AIRBAG;
    valid_pre.ignition_cycle = 4;
    valid_pre.time_zero_ms = 7490;
    valid_pre.n_pre = EDR_PRE_SAMPLES;
    valid_pre.n_pre10 = EDR_PRE10_SAMPLES;
    valid_pre.n_dv = 4;
    for (int i = 0; i < EDR_PRE_SAMPLES; i++) {
        valid_pre.pre[i].t_ms = 2500u + 10u * (uint32_t)i;
        valid_pre.pre[i].speed_kmh = 90.0f - 0.05f * (float)i;
        valid_pre.pre[i].brake_on = i > 400;
    }
    for (int i = 0; i < EDR_PRE10_SAMPLES; i++)
        valid_pre.pre10[i].t_ms = 2500u + 100u * (uint32_t)i;
    for (int i = 0; i < 4; i++)
        valid_pre.dv_kmh[i] = -3.0f * (float)i;
    valid_pre.max_dv_kmh = -9.0f;
    valid_pre.max_dv_time_ms = 30;
    edr_record_seal(&valid_pre, sk, pk);
    if (edr_record_check(&valid_pre, pk) != EDR_OK)
        FAIL("seed record does not verify");

    valid_full = valid_pre;
    memcpy(valid_full.prev_hash, valid_pre.hash, 32);
    valid_full.flags = EDR_FLAG_FULL | EDR_FLAG_LOCKED | EDR_FLAG_AIRBAG;
    valid_full.n_dv = EDR_DV_POINTS;
    for (int i = 0; i < EDR_DV_POINTS; i++)
        valid_full.dv_kmh[i] = -1.5f * (float)i;
    valid_full.max_dv_kmh = -37.5f;
    valid_full.max_dv_time_ms = 250;
    edr_record_seal(&valid_full, sk, pk);

    write_file(dir_full, "event_000001_pre.edr", &valid_pre, sizeof valid_pre);
    ready = 1;
}

/* Run fn's JSON output through the checker. */
static void json_entry_ok(const edr_record_t *r, edr_status_t st, const char *path)
{
    char *buf = NULL;
    size_t n = 0;
    FILE *f = open_memstream(&buf, &n);
    if (!f)
        FAIL("open_memstream");
    edr_json_entry(f, r ? r->seq : 1, path, r, st);
    fclose(f);
    if (!json_check(buf))
        FAIL("invalid JSON entry for status %d", (int)st);
    free(buf);
}

static int json_verify_ok(const char *dir, const uint8_t *pin, int require_key)
{
    char *buf = NULL;
    size_t n = 0;
    FILE *f = open_memstream(&buf, &n);
    if (!f)
        FAIL("open_memstream");
    int failures = edr_json_verify(f, dir, pin, require_key, 0);
    fclose(f);
    if (!json_check(buf))
        FAIL("invalid JSON document for %s", dir);
    free(buf);
    return failures;
}

/* Unpinned and pinned. With json, the pinned check runs through the JSON
 * writer (edr-verify -j -k), which prints every file of the store. */
static void store_check(const char *dir, const edr_record_t *r, int phase, int json)
{
    for (int pinned = 0; pinned <= 1; pinned++) {
        const uint8_t *pin = pinned ? pk : NULL;
        int failures = pinned && json ? json_verify_ok(dir, pin, 0)
                                      : edr_store_verify_all(dir, pin, NULL, NULL);
        const char *cls = edr_store_classify(dir, failures);
        if (failures == 0) {
            /* the store passed: so must the file that was written */
            edr_status_t st = edr_record_check(r, pin);
            if (!EDR_STATUS_GOOD(st))
                FAIL("store passed with a record that fails: %s", edr_status_str(st));
            uint32_t want = phase == EDR_PHASE_FULL ? EDR_FLAG_FULL : EDR_FLAG_PRE;
            if (!(r->flags & want) || r->seq != 1)
                FAIL("store passed with flags 0x%x seq %u", r->flags, r->seq);
            if (strcmp(cls, phase == EDR_PHASE_FULL ? "full" : "pre-only") != 0)
                FAIL("store passed, classified %s", cls);
        } else if (strcmp(cls, "corrupt") != 0) {
            FAIL("%d failure(s), classified %s", failures, cls);
        }
    }
}

static void one_record(const edr_record_t *r)
{
    static unsigned calls;
    edr_status_t st0 = edr_record_check(r, NULL);
    edr_status_t st1 = edr_record_check(r, pk);
    if (EDR_STATUS_GOOD(st1) && st1 != st0)
        FAIL("pinned %s but unpinned %s", edr_status_str(st1), edr_status_str(st0));
    /* the body is printed by the store's JSON below; here the entry for a
     * file that did not load, with an odd name */
    json_entry_ok(NULL, st1, "x/event_\"0001\\_pre.edr");

    /* as the only phase-1 file of a store */
    write_file(dir_pre, "event_000001_pre.edr", r, sizeof *r);
    store_check(dir_pre, r, EDR_PHASE_PRE, 1);

    /* as the phase-2 file chained to a valid phase 1 */
    tmp = *r;
    memcpy(tmp.prev_hash, valid_pre.hash, 32);
    write_file(dir_full, "event_000001_full.edr", &tmp, sizeof tmp);
    /* the JSON for this store repeats the valid phase 1: every 8th input */
    store_check(dir_full, &tmp, EDR_PHASE_FULL, ++calls % 8 == 0);
}

static void run_input(const uint8_t *data, size_t size)
{
    if (!ready)
        setup();
    memset(&in, 0, sizeof in);
    memcpy(&in, data, size < sizeof in ? size : sizeof in);
    one_record(&in);

    /* re-sealed: the same odd contents, now with a valid hash and signature */
    if (memcmp(in.magic, EDR_MAGIC, 8) == 0) {
        edr_record_t sealed = in;
        edr_record_seal(&sealed, sk, pk);
        edr_status_t st = edr_record_check(&sealed, pk);
        int in_range = sealed.version == EDR_VERSION && sealed.seq != 0 &&
                       sealed.n_pre <= EDR_PRE_SAMPLES && sealed.n_pre10 <= EDR_PRE10_SAMPLES &&
                       sealed.n_dv <= EDR_DV_POINTS;
        if (in_range && st != EDR_OK)
            FAIL("re-sealed record fails: %s", edr_status_str(st));
        if (!in_range && st == EDR_OK)
            FAIL("re-sealed record with fields out of range passes");
        one_record(&sealed);
    }
}

int LLVMFuzzerTestOneInput(const uint8_t *data, size_t size);
int LLVMFuzzerTestOneInput(const uint8_t *data, size_t size)
{
    run_input(data, size);
    return 0;
}

#ifdef FUZZ_STANDALONE
/* ------------------------------------------------------ standalone driver */

#define MAX_SEEDS 64

static uint8_t *seeds[MAX_SEEDS];
static size_t seed_len[MAX_SEEDS];
static int n_seeds;
static uint8_t work[EDR_RECORD_SIZE];
static uint64_t rng_state = 0x9e3779b97f4a7c15ull;
static long done;

static uint64_t rng(void)
{
    uint64_t x = rng_state;     /* xorshift64* */
    x ^= x >> 12;
    x ^= x << 25;
    x ^= x >> 27;
    rng_state = x;
    return x * 0x2545f4914f6cdd1dull;
}

static void add_seed(const void *buf, size_t n)
{
    if (n_seeds == MAX_SEEDS)
        return;
    seeds[n_seeds] = malloc(n ? n : 1);
    if (!seeds[n_seeds])
        FAIL("out of memory");
    memcpy(seeds[n_seeds], buf, n);
    seed_len[n_seeds++] = n;
}

static void add_file(const char *path)
{
    FILE *f = fopen(path, "rb");
    if (!f)
        FAIL("cannot read %s: %s", path, strerror(errno));
    static uint8_t buf[EDR_RECORD_SIZE + 4096];
    size_t n = fread(buf, 1, sizeof buf, f);
    fclose(f);
    add_seed(buf, n);
}

static void put_u32(uint8_t *p, size_t off, uint32_t v)
{
    memcpy(p + off, &v, 4);
}

static void put_f32(uint8_t *p, size_t off, float v)
{
    memcpy(p + off, &v, 4);
}

static const uint32_t special_u32[] = { 0, 1, 0xffffffffu, 0x7fffffffu };
#define N_SPECIAL_F 4
static float special_f32(int i)
{
    switch (i) {
    case 0:  return NAN;
    case 1:  return INFINITY;
    case 2:  return -INFINITY;
    default: return -0.0f;
    }
}

static int budget_left(long n)
{
    return done < n;
}

static void try_work(size_t len)
{
    run_input(work, len);
    done++;
}

static void load_seed(int s)
{
    memset(work, 0, sizeof work);
    memcpy(work, seeds[s], seed_len[s] < sizeof work ? seed_len[s] : sizeof work);
}

/* Float fields of the summary, the delta-V curve and one sample of each
 * array (offsets in the record). */
static size_t float_offsets(size_t *out)
{
    size_t n = 0;
    out[n++] = offsetof(edr_record_t, max_dv_kmh);
    for (int i = 0; i < EDR_DV_POINTS; i++)
        out[n++] = offsetof(edr_record_t, dv_kmh) + 4 * (size_t)i;
    for (size_t f = 4; f <= 20; f += 4) {
        out[n++] = offsetof(edr_record_t, pre) + f;
        out[n++] = offsetof(edr_record_t, pre) + (EDR_PRE_SAMPLES - 1) * sizeof(edr_sample_t) + f;
        out[n++] = offsetof(edr_record_t, pre10) + f;
    }
    return n;
}

int main(int argc, char **argv)
{
    long n = 100000;
    int opt;
    while ((opt = getopt(argc, argv, "n:r:")) != -1) {
        switch (opt) {
        case 'n': n = atol(optarg); break;
        case 'r': rng_state = strtoull(optarg, NULL, 0) | 1; break;
        default:
            fprintf(stderr, "usage: %s [-n count] [-r seed] [file ...]\n", argv[0]);
            return 2;
        }
    }
    setup();
    for (int i = optind; i < argc; i++)
        add_file(argv[i]);
    int from_files = n_seeds;

    /* built-in seeds: valid phase 1 and 2, a genuine tombstone of an
     * unlocked record, zeros, a short file */
    add_seed(&valid_pre, sizeof valid_pre);
    add_seed(&valid_full, sizeof valid_full);
    edr_record_t t = valid_full;
    t.flags &= ~(EDR_FLAG_LOCKED | EDR_FLAG_AIRBAG);
    edr_record_seal(&t, sk, pk);
    edr_record_tombstone(&t);
    if (edr_record_check(&t, pk) != EDR_ERASED)
        FAIL("built-in tombstone does not verify");
    add_seed(&t, sizeof t);
    memset(&t, 0, sizeof t);
    add_seed(&t, sizeof t);
    add_seed(&valid_pre, 100);

    /* 1. every seed as is, and truncated */
    long replayed = 0;
    for (int s = 0; s < n_seeds; s++) {
        run_input(seeds[s], seed_len[s]);
        run_input(seeds[s], seed_len[s] / 2);
        run_input(seeds[s], seed_len[s] ? seed_len[s] - 1 : 0);
        replayed += 3;
    }

    /* 2. deterministic: every u32 of the header and the summary set to each
     * special value; summary, delta-V and sample floats set to NaN, +-Inf, -0 */
    size_t foff[64];
    size_t nf = float_offsets(foff);
    size_t u32_end = offsetof(edr_record_t, pre);
    for (int s = 0; s < n_seeds && budget_left(n); s++) {
        for (size_t off = 0; off + 4 <= u32_end && budget_left(n); off += 4)
            for (int v = 0; v < 4 && budget_left(n); v++) {
                load_seed(s);
                put_u32(work, off, special_u32[v]);
                try_work(sizeof work);
            }
        for (size_t i = 0; i < nf && budget_left(n); i++)
            for (int v = 0; v < N_SPECIAL_F && budget_left(n); v++) {
                load_seed(s);
                put_f32(work, foff[i], special_f32(v));
                try_work(sizeof work);
            }
    }
    long systematic = done;

    /* 3. random: 1 to 4 stacked mutations of a random seed */
    while (budget_left(n)) {
        int s = (int)(rng() % (uint64_t)n_seeds);
        load_seed(s);
        size_t len = sizeof work;
        int k = 1 + (int)(rng() % 4);
        for (int m = 0; m < k; m++) {
            size_t word = (size_t)(rng() % (sizeof work / 4)) * 4;
            switch (rng() % 5) {
            case 0:
            case 1:
                work[rng() % sizeof work] ^= (uint8_t)(1u << (rng() % 8));
                break;
            case 2:
                put_u32(work, word, special_u32[rng() % 4]);
                break;
            case 3:
                put_f32(work, word, special_f32((int)(rng() % N_SPECIAL_F)));
                break;
            default:
                if (rng() % 8 == 0)
                    len = (size_t)(rng() % sizeof work);
                else
                    put_u32(work, (size_t)(rng() % (u32_end / 4)) * 4, (uint32_t)rng());
                break;
            }
        }
        try_work(len);
    }

    printf("fuzz_verify: %ld inputs (%d corpus files and %d built-in seeds replayed as %ld, "
           "%ld deterministic mutations, %ld random): no crash, every check consistent, "
           "every JSON document valid\n",
           replayed + done, from_files, n_seeds - from_files, replayed, systematic,
           done - systematic);
    return 0;
}
#endif
