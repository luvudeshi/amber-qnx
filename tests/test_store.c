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

/* Write a record over a committed file in place, as a store writer could. */
static void overwrite(const char *path, const edr_record_t *rec)
{
    chmod(path, 0644);
    int fd = open(path, O_WRONLY | O_TRUNC);
    CHECK(fd >= 0);
    if (fd >= 0) {
        CHECK(write(fd, rec, sizeof *rec) == (ssize_t)sizeof *rec);
        close(fd);
    }
}

static void write_file(const char *path, const void *buf, size_t n, mode_t mode)
{
    chmod(path, 0644);
    unlink(path);
    int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC, mode);
    CHECK(fd >= 0);
    if (fd >= 0) {
        CHECK(write(fd, buf, n) == (ssize_t)n);
        close(fd);
    }
}

static off_t file_size(const char *path)
{
    struct stat st;
    return stat(path, &st) == 0 ? st.st_size : -1;
}

/* The attack: take a sealed LOCKED record, set magic AMBERTMB, clear
 * LOCKED|AIRBAG and zero the data, without re-signing. Version 2 passed it as
 * ERASED; the header hash now binds the flags. */
static edr_record_t sealed, forged;
static void test_forged_tombstone(void)
{
    char dir[256], path[512];
    test_tmpdir(dir, sizeof dir, "store_forge");
    memset(prev, 0, 32);
    CHECK(edr_key_load_or_create(dir, sk, pk) == 0);
    commit_phase(dir, 1, EDR_PHASE_PRE);
    edr_record_init(&r, 1, prev);
    r.flags = EDR_FLAG_FULL | EDR_FLAG_LOCKED | EDR_FLAG_AIRBAG;
    r.ignition_cycle = 3;
    r.n_pre = 1;
    r.pre[0].speed_kmh = 60.0f;
    r.n_dv = EDR_DV_POINTS;
    r.dv_kmh[25] = -40.0f;
    r.max_dv_kmh = -40.0f;
    edr_record_seal(&r, sk, pk);
    CHECK(edr_store_commit(dir, &r) == 0);
    memcpy(prev, r.hash, 32);
    sealed = r;
    commit_phase(dir, 2, EDR_PHASE_PRE);
    commit_phase(dir, 2, EDR_PHASE_FULL);
    CHECK(verify(dir) == 0);
    CHECK(edr_store_tombstone(dir, 1, pk) == -EPERM);

    forged = sealed;
    memcpy(forged.magic, EDR_TOMB_MAGIC, 8);
    forged.flags &= ~(EDR_FLAG_LOCKED | EDR_FLAG_AIRBAG);
    memset((uint8_t *)&forged + EDR_HEADER_END, 0, EDR_DATA_END - EDR_HEADER_END);
    edr_status_t st = edr_record_check(&forged, pk);
    CHECK_MSG(st == EDR_ERR_HASH, "forged tombstone: %s", edr_status_str(st));
    CHECK(edr_record_check(&forged, NULL) == EDR_ERR_HASH);
    forged.flags |= EDR_FLAG_LOCKED;            /* keeping LOCKED is refused too */
    CHECK(edr_record_check(&forged, pk) == EDR_ERR_FIELDS);
    forged.flags = sealed.flags & ~(EDR_FLAG_LOCKED | EDR_FLAG_AIRBAG);

    /* the same in the store: the event fails, and so the store is corrupt */
    edr_store_path(dir, 1, EDR_PHASE_FULL, path, sizeof path);
    overwrite(path, &forged);
    CHECK(verify(dir) >= 1);
    CHECK_MSG(fails_at == 1, "forged tombstone reported at %d", fails_at);

    /* a genuine tombstone of an unlocked record verifies, and none of its
     * header fields can be changed afterwards */
    edr_store_path(dir, 2, EDR_PHASE_FULL, path, sizeof path);
    CHECK(edr_store_load(path, &sealed) == EDR_OK);
    edr_record_tombstone(&sealed);
    CHECK(edr_record_check(&sealed, pk) == EDR_ERASED);
    forged = sealed; forged.ignition_cycle ^= 1;
    CHECK(edr_record_check(&forged, pk) == EDR_ERR_HASH);
    forged = sealed; forged.seq = 7;
    CHECK(edr_record_check(&forged, pk) == EDR_ERR_HASH);
    forged = sealed; forged.prev_hash[0] ^= 1;
    CHECK(edr_record_check(&forged, pk) == EDR_ERR_HASH);
    forged = sealed; forged.data_hash[31] ^= 1;
    CHECK(edr_record_check(&forged, pk) == EDR_ERR_HASH);
    forged = sealed; forged.flags |= EDR_FLAG_AIRBAG;
    CHECK(edr_record_check(&forged, pk) == EDR_ERR_HASH);
    forged = sealed; forged.max_dv_kmh = -12.0f;    /* data must stay zero */
    CHECK(edr_record_check(&forged, pk) == EDR_ERR_FIELDS);
    /* and a sealed record's data is bound through data_hash */
    CHECK(edr_store_load(path, &forged) == EDR_OK);
    forged.max_dv_time_ms += 10;
    CHECK(edr_record_check(&forged, pk) == EDR_ERR_HASH);
}

/* A phase-1 tombstone with no phase-2 file: edr_store_tombstone() never
 * leaves one, so the store check fails it. A half-finished erase (phase 2
 * tombstoned, phase 1 not yet) still verifies. */
static void test_incomplete_erased(void)
{
    char dir[256], path[512];
    test_tmpdir(dir, sizeof dir, "store_incomplete");
    memset(prev, 0, 32);
    CHECK(edr_key_load_or_create(dir, sk, pk) == 0);
    commit_phase(dir, 1, EDR_PHASE_PRE);
    commit_phase(dir, 1, EDR_PHASE_FULL);
    commit_phase(dir, 2, EDR_PHASE_PRE);
    commit_phase(dir, 3, EDR_PHASE_PRE);
    CHECK(verify(dir) == 0);
    CHECK(edr_store_tombstone(dir, 2, pk) == -EPERM);

    edr_store_path(dir, 1, EDR_PHASE_FULL, path, sizeof path);
    CHECK(edr_store_load(path, &r) == EDR_OK);
    edr_record_tombstone(&r);
    overwrite(path, &r);
    CHECK(verify(dir) == 0);                     /* half-erased: still verifies */
    CHECK(edr_store_tombstone(dir, 1, pk) == 0); /* erasing again finishes it */
    CHECK(verify(dir) == 0);

    edr_store_path(dir, 2, EDR_PHASE_PRE, path, sizeof path);
    CHECK(edr_store_load(path, &r) == EDR_OK);
    edr_record_tombstone(&r);
    CHECK(edr_record_check(&r, pk) == EDR_ERASED);   /* valid on its own */
    overwrite(path, &r);
    CHECK(verify(dir) >= 1);
    CHECK_MSG(fails_at == 2, "incomplete erase reported at %d", fails_at);
}

/* Phase 1 is sealed before the lock decision, so it carries no LOCKED flag.
 * Tombstoning only the phase-1 file of a locked event (no key is needed) must
 * not pass: an approved erase tombstones phase 2 first. */
static void test_erased_before_full(void)
{
    char dir[256], path[512];
    test_tmpdir(dir, sizeof dir, "store_erase_order");
    memset(prev, 0, 32);
    CHECK(edr_key_load_or_create(dir, sk, pk) == 0);
    commit_phase(dir, 1, EDR_PHASE_PRE);
    edr_record_init(&r, 1, prev);
    r.flags = EDR_FLAG_FULL | EDR_FLAG_LOCKED | EDR_FLAG_AIRBAG;
    r.n_pre = 1;
    r.n_dv = EDR_DV_POINTS;
    r.dv_kmh[12] = -38.0f;
    r.max_dv_kmh = -38.0f;
    edr_record_seal(&r, sk, pk);
    CHECK(edr_store_commit(dir, &r) == 0);
    memcpy(prev, r.hash, 32);
    commit_phase(dir, 2, EDR_PHASE_PRE);
    CHECK(verify(dir) == 0);
    CHECK(edr_store_tombstone(dir, 1, pk) == -EPERM);

    edr_store_path(dir, 1, EDR_PHASE_PRE, path, sizeof path);
    CHECK(edr_store_load(path, &r) == EDR_OK);
    CHECK((r.flags & EDR_FLAG_LOCKED) == 0);
    edr_record_tombstone(&r);
    CHECK(edr_record_check(&r, pk) == EDR_ERASED);   /* valid on its own */
    overwrite(path, &r);
    CHECK(verify(dir) >= 1);
    CHECK_MSG(fails_at == 1, "phase 1 erased before phase 2 reported at %d", fails_at);
    CHECK(edr_store_tombstone(dir, 1, pk) == -EPERM); /* still locked */
}

/* .key and pubkey survive a power cut at any point. */
static void test_key_files(void)
{
    char dir[256], keyf[512], tmpf[512], pubf[512], path[512];
    uint8_t pk2[32], sk2[64], got[32];
    test_tmpdir(dir, sizeof dir, "store_key");
    snprintf(keyf, sizeof keyf, "%s/.key", dir);
    snprintf(tmpf, sizeof tmpf, "%s/.key.tmp", dir);
    snprintf(pubf, sizeof pubf, "%s/pubkey", dir);

    /* a short .key and no record: nothing was signed with it, start again */
    write_file(keyf, "short", 5, 0400);
    CHECK(edr_key_load_or_create(dir, sk, pk) == 0);
    CHECK(file_size(keyf) == 32);
    CHECK(access(tmpf, F_OK) != 0);
    CHECK(edr_pubkey_load(pubf, got) == 0 && memcmp(got, pk, 32) == 0);

    /* a cut before the link() leaves .key.tmp and no .key: a new key, and the
     * read-only leftover does not get in the way */
    CHECK(unlink(keyf) == 0);
    write_file(tmpf, "partial", 7, 0400);
    CHECK(edr_key_load_or_create(dir, sk2, pk2) == 0);
    CHECK(file_size(keyf) == 32);
    CHECK(access(tmpf, F_OK) != 0);
    CHECK(memcmp(pk2, pk, 32) != 0);
    CHECK(edr_pubkey_load(pubf, got) == 0 && memcmp(got, pk2, 32) == 0);
    memcpy(pk, pk2, 32);
    memcpy(sk, sk2, 64);

    /* a stale pubkey (and a read-only pubkey.tmp left by a cut) is replaced */
    write_file(pubf, "0123456789abcdef0123456789abcdef", 32, 0444);
    snprintf(path, sizeof path, "%s/pubkey.tmp", dir);
    write_file(path, "x", 1, 0444);
    CHECK(edr_key_load_or_create(dir, sk2, pk2) == 0);
    CHECK(memcmp(pk2, pk, 32) == 0);             /* same key */
    CHECK(edr_pubkey_load(pubf, got) == 0 && memcmp(got, pk, 32) == 0);
    CHECK(access(path, F_OK) != 0);

    /* with a record in the store, a damaged .key is fatal and is kept */
    memset(prev, 0, 32);
    commit_phase(dir, 1, EDR_PHASE_PRE);
    chmod(keyf, 0600);
    CHECK(truncate(keyf, 10) == 0);
    CHECK(edr_key_load_or_create(dir, sk2, pk2) == -EBADMSG);
    CHECK(file_size(keyf) == 10);
    CHECK(edr_pubkey_load(pubf, got) == 0 && memcmp(got, pk, 32) == 0);

    /* edr_store_write_replace: whole file replaced, no .tmp left behind */
    CHECK(edr_store_write_replace(dir, "ignition", "7\n", 2) == 0);
    CHECK(edr_store_write_replace(dir, "ignition", "12\n", 3) == 0);
    snprintf(path, sizeof path, "%s/ignition", dir);
    CHECK(file_size(path) == 3);
    snprintf(path, sizeof path, "%s/ignition.tmp", dir);
    CHECK(access(path, F_OK) != 0);
    CHECK(edr_store_write_replace(dir, "a/b", "x", 1) == -EINVAL);
    CHECK(edr_store_write_replace(dir, "", "x", 1) == -EINVAL);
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
    /* an incomplete event (phase 1 only: power lost mid-crash) stays */
    commit_phase(dir, 6, EDR_PHASE_PRE);
    CHECK(edr_store_tombstone(dir, 6, pk) == -EPERM);
    edr_store_path(dir, 6, EDR_PHASE_PRE, path, sizeof path);
    CHECK(edr_store_load(path, &r) == EDR_OK && edr_record_check(&r, pk) == EDR_OK);
    /* erasing the newest (complete, unlocked) event: the next event still chains */
    commit_phase(dir, 6, EDR_PHASE_FULL);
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

    test_forged_tombstone();
    test_incomplete_erased();
    test_erased_before_full();
    test_key_files();
    CHECK_DONE();
}
