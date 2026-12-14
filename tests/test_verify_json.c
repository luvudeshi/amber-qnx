/* edr-verify -j output (src/common/edr_json.c) on bad files: it must always be
 * valid JSON, never read past a record, print non-finite floats as null and
 * escape names. Leaves three bad stores in build/host/testdata/verify_json_*
 * for a sanitizer run of the real edr-verify -j.
 * SPDX-License-Identifier: Apache-2.0 */
#include "check.h"
#include "edr_json.h"
#include "edr_store.h"

#include <ctype.h>
#include <errno.h>
#include <fcntl.h>
#include <math.h>
#include <sys/stat.h>

static edr_record_t r;
static uint8_t sk[64], pk[32], prev[32];

/* ---------------------------------------------- a strict JSON checker */
static const char *jp;
static int jdepth;

static void ws(void)
{
    while (*jp == ' ' || *jp == '\n' || *jp == '\t' || *jp == '\r')
        jp++;
}

static int lit(const char *w)
{
    size_t n = strlen(w);
    if (strncmp(jp, w, n) != 0)
        return 0;
    jp += n;
    return 1;
}

static int string(void)
{
    if (*jp != '"')
        return 0;
    jp++;
    while (*jp && *jp != '"') {
        if ((unsigned char)*jp < 0x20)
            return 0;
        if (*jp == '\\') {
            jp++;
            if (*jp == 'u') {
                for (int i = 1; i <= 4; i++)
                    if (!isxdigit((unsigned char)jp[i]))
                        return 0;
                jp += 4;
            } else if (!*jp || !strchr("\"\\/bfnrt", *jp)) {
                return 0;
            }
        }
        jp++;
    }
    if (*jp != '"')
        return 0;
    jp++;
    return 1;
}

static int number(void)
{
    if (*jp == '-')
        jp++;
    if (!isdigit((unsigned char)*jp))
        return 0;
    if (*jp == '0')
        jp++;
    else
        while (isdigit((unsigned char)*jp))
            jp++;
    if (*jp == '.') {
        jp++;
        if (!isdigit((unsigned char)*jp))
            return 0;
        while (isdigit((unsigned char)*jp))
            jp++;
    }
    if (*jp == 'e' || *jp == 'E') {
        jp++;
        if (*jp == '+' || *jp == '-')
            jp++;
        if (!isdigit((unsigned char)*jp))
            return 0;
        while (isdigit((unsigned char)*jp))
            jp++;
    }
    return 1;
}

static int value(void);

static int members(char open, char close, int keyed)
{
    if (*jp != open)
        return 0;
    jp++;
    ws();
    if (*jp == close) {
        jp++;
        return 1;
    }
    for (;;) {
        ws();
        if (keyed) {
            if (!string())
                return 0;
            ws();
            if (*jp != ':')
                return 0;
            jp++;
        }
        if (!value())
            return 0;
        if (*jp == ',') {
            jp++;
            continue;
        }
        if (*jp == close) {
            jp++;
            return 1;
        }
        return 0;
    }
}

static int value(void)
{
    int ok;
    ws();
    if (++jdepth > 64)
        return 0;
    switch (*jp) {
    case '{': ok = members('{', '}', 1); break;
    case '[': ok = members('[', ']', 0); break;
    case '"': ok = string(); break;
    case 't': ok = lit("true"); break;
    case 'f': ok = lit("false"); break;
    case 'n': ok = lit("null"); break;
    default:  ok = number(); break;
    }
    jdepth--;
    ws();
    return ok;
}

static int json_valid(const char *s)
{
    jp = s;
    jdepth = 0;
    if (!value())
        return 0;
    return *jp == 0;
}

/* ---------------------------------------------- helpers */
static char *run(const char *dir, const uint8_t *pin, int require_key, int *failures)
{
    FILE *f = tmpfile();
    if (!f) {
        perror("tmpfile");
        exit(2);
    }
    *failures = edr_json_verify(f, dir, pin, require_key, 0);
    long n = ftell(f);
    rewind(f);
    char *buf = malloc((size_t)n + 1);
    if (!buf || fread(buf, 1, (size_t)n, f) != (size_t)n) {
        perror("read back");
        exit(2);
    }
    buf[n] = 0;
    fclose(f);
    return buf;
}

static int has(const char *buf, const char *s)
{
    return strstr(buf, s) != NULL;
}

/* printf's spelling of a non-finite float as a JSON value (the strict
 * checker rejects it as well) */
static int nonfinite(const char *buf)
{
    static const char *bad[] = { ":nan", ",nan", "[nan", ":-nan", ",-nan", "[-nan",
                                 ":inf", ",inf", "[inf", ":-inf", ",-inf", "[-inf" };
    for (size_t i = 0; i < sizeof bad / sizeof bad[0]; i++)
        if (has(buf, bad[i]))
            return 1;
    return 0;
}

static void fill(edr_record_t *rec, uint32_t seq, uint32_t flags)
{
    edr_record_init(rec, seq, prev);
    rec->flags = flags;
    rec->ignition_cycle = 1;
    rec->time_zero_ms = 1000;
    rec->n_pre = EDR_PRE_SAMPLES;
    for (uint32_t i = 0; i < rec->n_pre; i++) {
        rec->pre[i].t_ms = i * 10;
        rec->pre[i].speed_kmh = 50.0f;
        rec->pre[i].airbag_lamp = 1;
    }
    rec->n_pre10 = EDR_PRE10_SAMPLES;
    for (uint32_t i = 0; i < rec->n_pre10; i++)
        rec->pre10[i].accel_lat_g = 0.25f;
    rec->n_dv = EDR_DV_POINTS;
    for (uint32_t i = 0; i < rec->n_dv; i++)
        rec->dv_kmh[i] = i ? -4.0f * (float)i : 0.0f;  /* passes 25 km/h at 70 ms */
    rec->max_dv_kmh = rec->dv_kmh[EDR_DV_POINTS - 1];
    rec->max_dv_time_ms = 250;
}

static void commit_good(const char *dir, uint32_t seq, uint32_t flags)
{
    fill(&r, seq, flags);
    edr_record_seal(&r, sk, pk);
    CHECK(edr_store_commit(dir, &r) == 0);
    memcpy(prev, r.hash, 32);
}

/* a fresh store with key and one good record */
static void new_store(char *dir, size_t n, const char *name)
{
    test_tmpdir(dir, n, name);
    memset(prev, 0, 32);
    CHECK(edr_key_load_or_create(dir, sk, pk) == 0);
    commit_good(dir, 1, EDR_FLAG_PRE);
}

static void write_raw(const char *dir, uint32_t seq, int phase, const void *buf, size_t len)
{
    char path[512];
    edr_store_path(dir, seq, phase, path, sizeof path);
    int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0444);
    CHECK(fd >= 0);
    if (fd >= 0) {
        CHECK(write(fd, buf, len) == (ssize_t)len);
        close(fd);
    }
}

static void expect_corrupt(const char *dir, const char *what)
{
    int failures;
    char *out = run(dir, pk, 0, &failures);
    CHECK_MSG(json_valid(out), "%s: output is not valid JSON", what);
    CHECK_MSG(failures >= 1, "%s: %d failures", what, failures);
    CHECK_MSG(has(out, "\"outcome\":\"corrupt\""), "%s: outcome not corrupt", what);
    CHECK_MSG(!nonfinite(out), "%s: non-finite number printed", what);
    free(out);
}

int main(void)
{
    char dir[256];
    int failures;
    char *out;

    /* 1. n_dv huge (sealed, so only the count is wrong) */
    new_store(dir, sizeof dir, "verify_json_ndv");
    fill(&r, 2, EDR_FLAG_PRE);
    r.n_dv = 0x7fffffffu;
    r.n_pre = 0x7fffffffu;
    r.n_pre10 = 0xffffffffu;
    edr_record_seal(&r, sk, pk);
    write_raw(dir, 2, EDR_PHASE_PRE, &r, sizeof r);
    expect_corrupt(dir, "n_dv huge");
    out = run(dir, pk, 0, &failures);
    CHECK(has(out, "\"status\":\"field values out of range\""));
    CHECK(has(out, "\"pre\":{\"n\":500,"));     /* clamped to the array */
    CHECK(has(out, "\"pre10\":{\"n\":200,"));
    free(out);

    /* 2. max_dv NaN, written after sealing (and an infinite delta-V point) */
    new_store(dir, sizeof dir, "verify_json_nan");
    fill(&r, 2, EDR_FLAG_PRE);
    edr_record_seal(&r, sk, pk);
    r.max_dv_kmh = NAN;
    r.dv_kmh[3] = -INFINITY;
    r.pre[0].speed_kmh = NAN;
    write_raw(dir, 2, EDR_PHASE_PRE, &r, sizeof r);
    expect_corrupt(dir, "max_dv NaN");
    out = run(dir, pk, 0, &failures);
    CHECK(has(out, "\"max_dv_kmh\":null"));
    CHECK(has(out, "\"dv_kmh\":[0.00,-4.00,-8.00,null,"));
    CHECK(has(out, "\"status\":\"hash mismatch (record altered)\",\"ok\":false"));
    free(out);

    /* 3. bad magic: random bytes of the right size; no body is printed */
    new_store(dir, sizeof dir, "verify_json_magic");
    {
        static uint8_t junk[EDR_RECORD_SIZE];
        uint32_t x = 2463534242u;
        for (size_t i = 0; i < sizeof junk; i++) {
            x ^= x << 13; x ^= x >> 17; x ^= x << 5;
            junk[i] = (uint8_t)x;
        }
        memset(junk + offsetof(edr_record_t, n_pre), 0xff, 12);   /* huge counts too */
        write_raw(dir, 2, EDR_PHASE_PRE, junk, sizeof junk);
    }
    expect_corrupt(dir, "bad magic");
    out = run(dir, pk, 0, &failures);
    CHECK(has(out, "\"status\":\"not an Amber record\",\"ok\":false,\"erased\":false}"));
    free(out);

    /* a validly sealed record holding non-finite values: verifies, prints null */
    new_store(dir, sizeof dir, "verify_json_signed_nan");
    fill(&r, 2, EDR_FLAG_PRE);
    r.max_dv_kmh = INFINITY;
    r.pre10[5].speed_kmh = NAN;
    edr_record_seal(&r, sk, pk);
    CHECK(edr_store_commit(dir, &r) == 0);
    out = run(dir, pk, 0, &failures);
    CHECK(json_valid(out));
    CHECK(failures == 0 && has(out, "\"outcome\":\"pre-only\""));
    CHECK(has(out, "\"max_dv_kmh\":null"));
    free(out);

    /* the new keys */
    new_store(dir, sizeof dir, "verify_json_keys");
    commit_good(dir, 1, EDR_FLAG_FULL | EDR_FLAG_LOCKED | EDR_FLAG_AIRBAG);
    fill(&r, 2, EDR_FLAG_PRE);
    for (uint32_t i = 0; i < r.n_dv; i++)
        r.dv_kmh[i] = -1.0f;                    /* never reaches 25 km/h */
    edr_record_seal(&r, sk, pk);
    CHECK(edr_store_commit(dir, &r) == 0);
    out = run(dir, pk, 0, &failures);
    CHECK(json_valid(out));
    CHECK_MSG(failures == 0, "keys store: %d failures", failures);
    CHECK(has(out, "\"phase\":\"full\",\"file\":\"event_000001_full.edr\""));
    CHECK(has(out, "\"complete_file\":true"));
    CHECK(has(out, "\"complete_file\":false"));
    CHECK(has(out, "\"time_to_deploy_ms\":70,"));
    CHECK(has(out, "\"time_to_deploy_ms\":null,"));
    CHECK(has(out, "\"airbag_lamp\":[1,1,"));
    CHECK(has(out, "\"pre10\":{\"n\":200,\"t_ms\":["));
    CHECK(has(out, "\"accel_lat_g\":[0.250,"));
    CHECK(has(out, "\"data_hash\":\""));
    CHECK(has(out, "\"key_pinned\":true,\"key_required\":false"));
    free(out);

    /* -K: records but no pinned key is a failure; an empty store is not */
    out = run(dir, NULL, 1, &failures);
    CHECK(json_valid(out));
    CHECK(failures == 1 && has(out, "\"outcome\":\"corrupt\"") && has(out, "\"error\":"));
    free(out);
    out = run(dir, NULL, 0, &failures);
    CHECK(failures == 0 && has(out, "\"key_pinned\":false"));
    free(out);
    test_tmpdir(dir, sizeof dir, "verify_json_empty");
    out = run(dir, NULL, 1, &failures);
    CHECK(json_valid(out));
    CHECK(failures == 0 && has(out, "\"outcome\":\"absent\""));
    free(out);

    /* names are escaped */
    {
        char odd[256];
        snprintf(odd, sizeof odd, "build/host/testdata/verify_json_q\"b\\t\tc");
        char cmd[600];
        snprintf(cmd, sizeof cmd, "rm -rf 'build/host/testdata/verify_json_q'*");
        if (system(cmd) != 0)
            perror("rm");
        CHECK(mkdir(odd, 0755) == 0);
        memset(prev, 0, 32);
        CHECK(edr_key_load_or_create(odd, sk, pk) == 0);
        commit_good(odd, 1, EDR_FLAG_PRE);
        out = run(odd, pk, 0, &failures);
        CHECK_MSG(json_valid(out), "escaped dir: not valid JSON");
        CHECK(has(out, "verify_json_q\\\"b\\\\t\\u0009c\""));
        free(out);
        FILE *f = tmpfile();
        if (f) {
            edr_json_error(f, odd, "bad \"thing\"\n");
            long n = ftell(f);
            rewind(f);
            char buf[512];
            size_t got = fread(buf, 1, n < 511 ? (size_t)n : 511, f);
            buf[got] = 0;
            CHECK(json_valid(buf));
            fclose(f);
        }
    }
    CHECK_DONE();
}
