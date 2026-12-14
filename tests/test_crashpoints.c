/* Crash points: kill the store after every storage syscall, one at a time.
 *
 * edr_store.c is built here with -DEDR_FAULT, so a child process run with
 * EDR_FAULT_AT=k _exit()s right after its k-th open, write, fsync, rename,
 * unlink, link or ftruncate. For k = 1, 2, ... until a child finishes uncut,
 * the parent then does what boot does (remove leftover .tmp files, verify the
 * whole store against the pinned key, classify it) and checks that the
 * recorder can open the store and seal a new event that verifies.
 *
 * Three operations, each cut at every point:
 *   - the two-phase commit of event 3 on a 2-event chain (the real recorder
 *     driving a frontal crash);
 *   - edr_store_tombstone() of event 3 (an unlocked, complete event);
 *   - first boot: device key and pubkey creation, then the first event.
 *
 * This models the process dying between two syscalls with the page cache
 * intact. It does not model a disk cache that loses or reorders writes that
 * were not fsynced. Prints counts per outcome only.
 *
 * SPDX-License-Identifier: Apache-2.0 */
#include "check.h"
#include "edr_store.h"
#include "recorder.h"
#include "scenario.h"

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <sys/wait.h>

#define MAX_POINTS 400          /* far more than any operation needs */

static recorder_t rec;
static edr_record_t r;

/* Drive one crash through the real recorder and commit both phases.
 * 0, or a negative errno / -1 when no phase 2 was committed. */
static int drive_event(const char *dir, uint32_t ignition, int scenario, uint32_t seed)
{
    int rc = recorder_open(&rec, dir, ignition);
    if (rc != 0)
        return rc;
    vehicle_t v;
    vehicle_init(&v, seed);
    vehicle_set_scenario(&v, (scenario_id_t)scenario);
    for (int i = 0; i < 1500; i++) {
        edr_sample_t s;
        vehicle_step(&v, &s);
        int phase = recorder_feed(&rec, &s);
        if (!phase)
            continue;
        rc = recorder_commit(&rec);
        if (rc != 0)
            return rc;
        if (phase == EDR_PHASE_FULL)
            return 0;
    }
    return -1;
}

/* Copy every regular file of src (dot files too) into an empty dst, keeping
 * the mode. */
static void copy_dir(const char *src, const char *dst)
{
    DIR *d = opendir(src);
    CHECK(d != NULL);
    if (!d)
        return;
    struct dirent *e;
    static uint8_t buf[65536];
    char a[512], b[512];
    while ((e = readdir(d))) {
        struct stat st;
        snprintf(a, sizeof a, "%s/%s", src, e->d_name);
        snprintf(b, sizeof b, "%s/%s", dst, e->d_name);
        if (lstat(a, &st) != 0 || !S_ISREG(st.st_mode))
            continue;
        int in = open(a, O_RDONLY);
        int out = open(b, O_WRONLY | O_CREAT | O_TRUNC, 0600);
        CHECK(in >= 0 && out >= 0);
        ssize_t n;
        while (in >= 0 && out >= 0 && (n = read(in, buf, sizeof buf)) > 0)
            CHECK(write(out, buf, (size_t)n) == n);
        if (out >= 0) {
            fchmod(out, st.st_mode & 07777);
            close(out);
        }
        if (in >= 0)
            close(in);
    }
    closedir(d);
}

static int exists(const char *dir, const char *name)
{
    char p[512];
    snprintf(p, sizeof p, "%s/%s", dir, name);
    return access(p, F_OK) == 0;
}

/* Run fn(dir) in a child cut after its k-th storage call. Returns 99 when it
 * was cut, 0 when it finished, anything else is a failure. */
static int run_cut(const char *dir, long k, int (*fn)(const char *))
{
    fflush(NULL);
    pid_t pid = fork();
    if (pid < 0) {
        perror("fork");
        exit(2);
    }
    if (pid == 0) {
        char v[32];
        snprintf(v, sizeof v, "%ld", k);
        setenv("EDR_FAULT_AT", v, 1);
        _exit(fn(dir) == 0 ? 0 : 3);
    }
    int status = 0;
    while (waitpid(pid, &status, 0) < 0 && errno == EINTR)
        ;
    return WIFEXITED(status) ? WEXITSTATUS(status) : 128 + WTERMSIG(status);
}

/* Boot after the cut: clean up, verify pinned, classify. Returns failures. */
static int boot_check(const char *dir, const uint8_t *pin, const char *what, long k)
{
    edr_store_cleanup_tmp(dir);
    int failures = edr_store_verify_all(dir, pin, NULL, NULL);
    const char *cls = edr_store_classify(dir, failures);
    CHECK_MSG(failures == 0, "%s cut at %ld: %d verify failure(s), outcome %s", what, k,
              failures, cls);
    CHECK_MSG(strcmp(cls, "absent") == 0 || strcmp(cls, "pre-only") == 0 ||
              strcmp(cls, "full") == 0, "%s cut at %ld: outcome %s", what, k, cls);
    return failures;
}

/* The recorder still opens the store and seals a new event that verifies. */
static void next_event_check(const char *dir, const char *what, long k)
{
    int rc = drive_event(dir, 9, SCN_REAR_END, 77);
    CHECK_MSG(rc == 0, "%s cut at %ld: next event: %d", what, k, rc);
    uint8_t pub[32];
    char pf[512];
    snprintf(pf, sizeof pf, "%s/pubkey", dir);
    CHECK_MSG(edr_pubkey_load(pf, pub) == 0 && memcmp(pub, rec.pk, 32) == 0,
              "%s cut at %ld: pubkey does not match the device key", what, k);
    int failures = edr_store_verify_all(dir, rec.pk, NULL, NULL);
    CHECK_MSG(failures == 0, "%s cut at %ld: after the next event: %d failure(s)", what, k,
              failures);
    CHECK_MSG(strcmp(edr_store_classify(dir, failures), "full") == 0,
              "%s cut at %ld: newest event not full", what, k);
}

static uint8_t base_pk[32];

/* ------------------------------------------------ operations under test */

static int op_commit(const char *dir)
{
    return drive_event(dir, 2, SCN_FRONTAL, 3);
}

static int op_tombstone(const char *dir)
{
    return edr_store_tombstone(dir, 3, base_pk);
}

static int op_first_boot(const char *dir)
{
    return drive_event(dir, 1, SCN_FRONTAL, 1);
}

/* ------------------------------------------------------------- the runs */

static void make_base(const char *dir, int events)
{
    static const int scn[] = { SCN_FRONTAL, SCN_REAR_END, SCN_REAR_END };
    for (int i = 0; i < events; i++)
        CHECK(drive_event(dir, 1, scn[i], 100u + (uint32_t)i) == 0);
    memcpy(base_pk, rec.pk, 32);
    CHECK(edr_store_verify_all(dir, base_pk, NULL, NULL) == 0);
}

static void reset(const char *work, const char *base)
{
    char cmd[600];
    snprintf(cmd, sizeof cmd, "rm -rf '%s' && mkdir -p '%s'", work, work);
    if (system(cmd) != 0)
        exit(2);
    if (base)
        copy_dir(base, work);
}

static void test_commit(void)
{
    char base[256], work[256];
    test_tmpdir(base, sizeof base, "crash_commit_base");
    test_tmpdir(work, sizeof work, "crash_commit");
    make_base(base, 2);
    int n_absent = 0, n_pre = 0, n_full = 0, points = 0, finished = 0;
    for (long k = 1; k <= MAX_POINTS && !finished; k++) {
        reset(work, base);
        int st = run_cut(work, k, op_commit);
        CHECK_MSG(st == 99 || st == 0, "commit cut at %ld: child status %d", k, st);
        if (st != 99 && st != 0)
            break;
        finished = st == 0;
        points += st == 99;
        boot_check(work, base_pk, "commit", k);
        int pre = exists(work, "event_000003_pre.edr");
        int full = exists(work, "event_000003_full.edr");
        CHECK_MSG(pre || !full, "commit cut at %ld: phase 2 without phase 1", k);
        if (finished)
            CHECK(pre && full);
        else if (full)
            n_full++;
        else if (pre)
            n_pre++;
        else
            n_absent++;
        next_event_check(work, "commit", k);
    }
    CHECK(finished && points > 0);
    printf("  two-phase commit of event 3: %d crash points: absent %d, pre-only %d, full %d; "
           "uncut run full\n", points, n_absent, n_pre, n_full);
}

static void test_tombstone(void)
{
    char base[256], work[256];
    test_tmpdir(base, sizeof base, "crash_erase_base");
    test_tmpdir(work, sizeof work, "crash_erase");
    make_base(base, 3);                 /* event 3: rear-end, complete, unlocked */
    int n_live = 0, n_half = 0, n_erased = 0, points = 0, finished = 0;
    for (long k = 1; k <= MAX_POINTS && !finished; k++) {
        reset(work, base);
        int st = run_cut(work, k, op_tombstone);
        CHECK_MSG(st == 99 || st == 0, "erase cut at %ld: child status %d", k, st);
        if (st != 99 && st != 0)
            break;
        finished = st == 0;
        points += st == 99;
        boot_check(work, base_pk, "erase", k);
        char path[512];
        int tomb[2] = {0, 0};
        for (int ph = EDR_PHASE_PRE; ph <= EDR_PHASE_FULL; ph++) {
            edr_store_path(work, 3, ph, path, sizeof path);
            CHECK(edr_store_load(path, &r) == EDR_OK);
            tomb[ph == EDR_PHASE_FULL] = memcmp(r.magic, EDR_TOMB_MAGIC, 8) == 0;
        }
        CHECK_MSG(!tomb[0] || tomb[1], "erase cut at %ld: phase 1 erased before phase 2", k);
        if (finished)
            CHECK(tomb[0] && tomb[1]);
        else if (tomb[0])
            n_erased++;
        else if (tomb[1])
            n_half++;
        else
            n_live++;
        /* erasing again finishes the job */
        int rc = edr_store_tombstone(work, 3, base_pk);
        CHECK_MSG(rc == 0 || rc == -EALREADY, "erase cut at %ld: erase again: %d", k, rc);
        CHECK(edr_store_verify_all(work, base_pk, NULL, NULL) == 0);
        next_event_check(work, "erase", k);
    }
    CHECK(finished && points > 0);
    printf("  erase of event 3: %d crash points: untouched %d, phase 2 erased %d, "
           "both erased %d; uncut run both erased\n", points, n_live, n_half, n_erased);
}

static void test_first_boot(void)
{
    char work[256];
    test_tmpdir(work, sizeof work, "crash_firstboot");
    int n_nokey = 0, n_nopub = 0, n_keyonly = 0, n_pre = 0, n_full = 0, points = 0,
        finished = 0;
    for (long k = 1; k <= MAX_POINTS && !finished; k++) {
        reset(work, NULL);
        int st = run_cut(work, k, op_first_boot);
        CHECK_MSG(st == 99 || st == 0, "first boot cut at %ld: child status %d", k, st);
        if (st != 99 && st != 0)
            break;
        finished = st == 0;
        points += st == 99;
        int key = exists(work, ".key"), pub = exists(work, "pubkey");
        int pre = exists(work, "event_000001_pre.edr"), full = exists(work, "event_000001_full.edr");
        CHECK_MSG(key || (!pub && !pre), "first boot cut at %ld: files without a key", k);
        uint8_t pin[32];
        char pf[512];
        snprintf(pf, sizeof pf, "%s/pubkey", work);
        int have_pin = pub && edr_pubkey_load(pf, pin) == 0;
        CHECK_MSG(!pub || have_pin, "first boot cut at %ld: torn pubkey", k);
        boot_check(work, have_pin ? pin : NULL, "first boot", k);
        if (finished)
            CHECK(key && pub && pre && full);
        else if (!key)
            n_nokey++;
        else if (!pub)
            n_nopub++;
        else if (!pre)
            n_keyonly++;
        else if (!full)
            n_pre++;
        else
            n_full++;
        next_event_check(work, "first boot", k);
    }
    CHECK(finished && points > 0);
    printf("  first boot (key, pubkey, first event): %d crash points: no key %d, "
           "key without pubkey %d, key and pubkey %d, pre-only %d, full %d; uncut run full\n",
           points, n_nokey, n_nopub, n_keyonly, n_pre, n_full);
}

int main(void)
{
    if (getenv("EDR_FAULT_AT")) {
        fprintf(stderr, "unset EDR_FAULT_AT first\n");
        return 2;
    }
    test_commit();
    test_tombstone();
    test_first_boot();
    CHECK_DONE();
}
