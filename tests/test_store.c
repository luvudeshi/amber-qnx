/* Storage: commit protocol, chain verification, tamper and deletion detection,
 * leftover .tmp cleanup.  SPDX-License-Identifier: Apache-2.0 */
#include "check.h"
#include "edr_store.h"

#include <errno.h>
#include <fcntl.h>
#include <sys/stat.h>

static edr_record_t r;
static uint8_t sk[64], pk[32];
static uint8_t prev[32];

static void commit_phase(const char *dir, uint32_t seq, int phase)
{
    edr_record_init(&r, seq, prev);
    r.flags = phase == EDR_PHASE_FULL ? EDR_FLAG_FULL : EDR_FLAG_PRE;
    r.n_pre = 1;
    r.pre[0].speed_kmh = (float)seq;
    edr_record_seal(&r, sk, pk);
    CHECK(edr_store_commit(dir, &r) == 0);
    memcpy(prev, r.hash, 32);
}

static void commit(const char *dir, uint32_t seq)
{
    commit_phase(dir, seq, EDR_PHASE_PRE);
}

static int fails_at;
static void cb(void *ctx, uint32_t seq, const char *path, const edr_record_t *rec, edr_status_t st)
{
    (void)ctx; (void)path; (void)rec;
    if (!EDR_STATUS_GOOD(st) && !fails_at)
        fails_at = (int)seq;
}

static int verify(const char *dir)
{
    fails_at = 0;
    return edr_store_verify_all(dir, pk, cb, NULL);
}

int main(void)
{
    char dir[256], path[512];
    int fd;
    test_tmpdir(dir, sizeof dir, "store");

    CHECK(edr_key_load_or_create(dir, sk, pk) == 0);
    uint8_t pk_again[32], sk_again[64];
    CHECK(edr_key_load_or_create(dir, sk_again, pk_again) == 0);
    CHECK(memcmp(pk, pk_again, 32) == 0);       /* key persists */

    test_tmpdir(dir, sizeof dir, "store_empty");
    CHECK(strcmp(edr_store_classify(dir, 0), "absent") == 0);
    snprintf(path, sizeof path, "%s/event_000001_pre.tmp", dir);
    fd = open(path, O_WRONLY | O_CREAT, 0644);
    CHECK(fd >= 0); if (fd >= 0) { (void)write(fd, "partial", 7); close(fd); }
    CHECK(strcmp(edr_store_classify(dir, verify(dir)), "absent") == 0);

    test_tmpdir(dir, sizeof dir, "store");
    memset(prev, 0, 32);
    CHECK(edr_key_load_or_create(dir, sk, pk) == 0);
    for (uint32_t s = 1; s <= 5; s++)
        commit(dir, s);
    CHECK(verify(dir) == 0);
    CHECK(strcmp(edr_store_classify(dir, 0), "pre-only") == 0);

    uint32_t seqs[16];
    CHECK(edr_store_scan(dir, seqs, 16) == 5);

    /* leftover .tmp from an interrupted commit is removed, chain still OK */
    snprintf(path, sizeof path, "%s/event_000006_pre.tmp", dir);
    fd = open(path, O_WRONLY | O_CREAT, 0644);
    CHECK(fd >= 0); if (fd >= 0) { (void)write(fd, "partial", 7); close(fd); }
    CHECK(edr_store_cleanup_tmp(dir) == 1);
    CHECK(access(path, F_OK) != 0);
    CHECK(verify(dir) == 0);

    /* flip one byte in record 3 -> record 3 fails (hash) and so does 4 (chain) */
    edr_store_path(dir, 3, EDR_PHASE_PRE, path, sizeof path);
    chmod(path, 0644);
    fd = open(path, O_RDWR);
    CHECK(fd >= 0);
    if (fd >= 0) {
        uint8_t b;
        lseek(fd, 200, SEEK_SET); (void)read(fd, &b, 1);
        b ^= 0x01;
        lseek(fd, 200, SEEK_SET); (void)write(fd, &b, 1);
        close(fd);
    }
    CHECK(verify(dir) >= 1);
    CHECK(strcmp(edr_store_classify(dir, 1), "corrupt") == 0);
    CHECK_MSG(fails_at == 3, "first failure at %d", fails_at);

    /* deleting a record is detected as a gap */
    test_tmpdir(dir, sizeof dir, "store_gap");
    memset(prev, 0, 32);
    CHECK(edr_key_load_or_create(dir, sk, pk) == 0);
    for (uint32_t s = 1; s <= 4; s++)
        commit(dir, s);
    edr_store_path(dir, 2, EDR_PHASE_PRE, path, sizeof path);
    CHECK(unlink(path) == 0);
    CHECK(verify(dir) >= 1);
    CHECK_MSG(fails_at == 3, "gap reported at %d", fails_at);

    /* phase 2 chains to phase 1; phase 2 alone is a failure */
    test_tmpdir(dir, sizeof dir, "store_phases");
    memset(prev, 0, 32);
    CHECK(edr_key_load_or_create(dir, sk, pk) == 0);
    commit_phase(dir, 1, EDR_PHASE_PRE);
    commit_phase(dir, 1, EDR_PHASE_FULL);
    CHECK(verify(dir) == 0);
    CHECK(strcmp(edr_store_classify(dir, 0), "full") == 0);
    edr_store_path(dir, 1, EDR_PHASE_PRE, path, sizeof path);
    CHECK(unlink(path) == 0);
    CHECK(verify(dir) >= 1);

    /* a torn pre file (a few bytes, not a full record) is a failure */
    test_tmpdir(dir, sizeof dir, "store_torn");
    snprintf(path, sizeof path, "%s/event_000003_pre.edr", dir);
    fd = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0644);
    CHECK(fd >= 0);
    if (fd >= 0) {
        (void)write(fd, "torn", 4);
        close(fd);
    }
    CHECK(verify(dir) >= 1);
    CHECK(strcmp(edr_store_classify(dir, 1), "corrupt") == 0);

    /* a committed file is never replaced; seq must be in 1..EDR_MAX_RECORDS */
    test_tmpdir(dir, sizeof dir, "store_tomb");
    memset(prev, 0, 32);
    CHECK(edr_key_load_or_create(dir, sk, pk) == 0);
    for (uint32_t s = 1; s <= 4; s++) {
        commit_phase(dir, s, EDR_PHASE_PRE);
        commit_phase(dir, s, EDR_PHASE_FULL);
    }
    edr_record_init(&r, 2, prev);
    r.flags = EDR_FLAG_PRE;
    edr_record_seal(&r, sk, pk);
    CHECK(edr_store_commit(dir, &r) == -EEXIST);
    r.seq = EDR_MAX_RECORDS + 1;
    CHECK(edr_store_commit(dir, &r) == -ERANGE);
    CHECK(verify(dir) == 0);

    /* only canonical names are records */
    const char *junk[] = { "event_-1_pre.edr", "event_1_pre.edr", "event_0000001_pre.edr",
                           "event_999999_full.edr", "event_000000_pre.edr",
                           "event_000005_pre.edrx", "event_000005.edr" };
    for (size_t i = 0; i < sizeof junk / sizeof junk[0]; i++) {
        snprintf(path, sizeof path, "%s/%s", dir, junk[i]);
        fd = open(path, O_WRONLY | O_CREAT, 0644);
        if (fd >= 0) close(fd);
    }
    uint32_t sq = 0;
    int ph = 0;
    CHECK(edr_store_scan(dir, seqs, 16) == 4);
    CHECK(edr_store_parse_name("event_000042_full.edr", &sq, &ph) == 0 && sq == 42 &&
          ph == EDR_PHASE_FULL);
    CHECK(edr_store_parse_name("event_42_pre.edr", &sq, NULL) != 0);
    CHECK(verify(dir) == 0);

    /* erase = tombstones: the chain and the sequence stay intact */
    CHECK(edr_store_tombstone(dir, 2, pk) == 0);
    CHECK(edr_store_tombstone(dir, 2, pk) == -EALREADY);
    CHECK(verify(dir) == 0);
    for (int p = EDR_PHASE_PRE; p <= EDR_PHASE_FULL; p++) {
        edr_store_path(dir, 2, p, path, sizeof path);
        CHECK(edr_store_load(path, &r) == EDR_OK);
        CHECK(edr_record_check(&r, pk) == EDR_ERASED);
        CHECK(r.n_pre == 0 && r.pre[0].speed_kmh == 0.0f);   /* the data is gone */
    }
    /* a tombstone may not claim to be a locked record */
    r.flags |= EDR_FLAG_LOCKED;
    CHECK(edr_record_check(&r, pk) == EDR_ERR_FIELDS);
    /* an event whose full record is locked cannot be erased */
    commit_phase(dir, 5, EDR_PHASE_PRE);
    edr_record_init(&r, 5, prev);
    r.flags = EDR_FLAG_FULL | EDR_FLAG_LOCKED;
    edr_record_seal(&r, sk, pk);
    CHECK(edr_store_commit(dir, &r) == 0);
    memcpy(prev, r.hash, 32);
    CHECK(edr_store_tombstone(dir, 5, pk) == -EPERM);
    CHECK(edr_store_tombstone(dir, 9, pk) == -ENOENT);
    /* erasing the newest event: the next event still chains */
    commit_phase(dir, 6, EDR_PHASE_PRE);
    CHECK(edr_store_tombstone(dir, 6, pk) == 0);
    commit_phase(dir, 7, EDR_PHASE_PRE);
    commit_phase(dir, 7, EDR_PHASE_FULL);
    CHECK(verify(dir) == 0);
    CHECK(strcmp(edr_store_classify(dir, 0), "full") == 0);

    /* space reserve: allocated, idempotent, not a record */
    CHECK(edr_store_reserve(dir, 4) == 0);
    CHECK(edr_store_reserve_bytes(dir) == 4 * (off_t)EDR_RECORD_SIZE);
    CHECK(edr_store_reserve(dir, 4) == 0);
    CHECK(edr_store_reserve_bytes(dir) == 4 * (off_t)EDR_RECORD_SIZE);
    CHECK(edr_store_scan(dir, seqs, 16) == 7);
    CHECK(verify(dir) == 0);
    CHECK_DONE();
}
