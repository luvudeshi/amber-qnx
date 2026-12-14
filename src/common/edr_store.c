/* Amber - crash-safe record storage.  SPDX-License-Identifier: Apache-2.0 */
#include "edr_store.h"

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

void edr_store_path(const char *dir, uint32_t seq, int phase, char *out, size_t n)
{
    const char *kind = phase == EDR_PHASE_FULL ? "full" : "pre";
    snprintf(out, n, "%s/event_%06u_%s.edr", dir, seq, kind);
}

static int record_phase(const edr_record_t *r)
{
    return (r->flags & EDR_FLAG_FULL) ? EDR_PHASE_FULL : EDR_PHASE_PRE;
}

static int write_all(int fd, const void *buf, size_t len)
{
    const uint8_t *p = buf;
    while (len) {
        ssize_t w = write(fd, p, len);
        if (w < 0) {
            if (errno == EINTR)
                continue;
            return -errno;
        }
        p += w;
        len -= (size_t)w;
    }
    return 0;
}

static int fsync_dir(const char *dir)
{
    int dfd = open(dir, O_RDONLY);
    if (dfd < 0)
        return -errno;
    int rc = fsync(dfd) == 0 ? 0 : -errno;
    close(dfd);
    if (rc == -EINVAL || rc == -EBADF || rc == -ENOTSUP) {
        sync();                 /* some filesystems refuse fsync on a directory */
        rc = 0;
    }
    return rc;
}

/* ------------------------------------------------------------- reserve */

static uint8_t zeros[16384];

int edr_store_reserve(const char *dir, unsigned nrecords)
{
    char path[512];
    snprintf(path, sizeof path, "%s/" EDR_RESERVE_NAME, dir);
    int fd = open(path, O_WRONLY | O_CREAT, 0600);
    if (fd < 0)
        return -errno;
    struct stat st;
    if (fstat(fd, &st) != 0 || !S_ISREG(st.st_mode)) {
        close(fd);
        return -EINVAL;
    }
    off_t want = (off_t)nrecords * (off_t)EDR_RECORD_SIZE;
    off_t have = st.st_size;
    int rc = 0;
    if (have < want && lseek(fd, have, SEEK_SET) == have) {
        /* real zeros, not a sparse ftruncate: the blocks must be allocated */
        while (have < want) {
            size_t n = (size_t)(want - have) < sizeof zeros ? (size_t)(want - have) : sizeof zeros;
            ssize_t w = write(fd, zeros, n);
            if (w <= 0) {
                rc = w < 0 ? -errno : -EIO;
                break;
            }
            have += w;
        }
        if (fsync(fd) != 0 && rc == 0)
            rc = -errno;
    }
    close(fd);
    return rc;
}

/* Give back up to `bytes` of the reserve. Returns 1 if anything was freed. */
static int reserve_release(const char *dir, off_t bytes)
{
    char path[512];
    snprintf(path, sizeof path, "%s/" EDR_RESERVE_NAME, dir);
    int fd = open(path, O_WRONLY);
    if (fd < 0)
        return 0;
    struct stat st;
    int freed = 0;
    if (fstat(fd, &st) == 0 && S_ISREG(st.st_mode) && st.st_size > 0) {
        off_t left = st.st_size > bytes ? st.st_size - bytes : 0;
        if (ftruncate(fd, left) == 0) {
            fsync(fd);
            freed = 1;
        }
    }
    close(fd);
    return freed;
}

off_t edr_store_reserve_bytes(const char *dir)
{
    char path[512];
    struct stat st;
    snprintf(path, sizeof path, "%s/" EDR_RESERVE_NAME, dir);
    return stat(path, &st) == 0 ? st.st_size : 0;
}

/* -------------------------------------------------------------- commit */

/* Write tmp, fsync, rename over fin, fsync the directory. */
static int write_replace(const char *dir, const char *tmp, const char *fin,
                         const edr_record_t *r)
{
    int fd = open(tmp, O_WRONLY | O_CREAT | O_TRUNC, 0444);
    if (fd < 0)
        return -errno;
    int rc = write_all(fd, r, sizeof(*r));
    if (rc == 0 && fsync(fd) != 0)
        rc = -errno;
    close(fd);
    if (rc != 0) {
        unlink(tmp);
        return rc;
    }
    if (rename(tmp, fin) != 0) {
        rc = -errno;
        unlink(tmp);
        return rc;
    }
    return fsync_dir(dir);
}

int edr_store_commit(const char *dir, const edr_record_t *r)
{
    char tmp[512], fin[512];
    if (r->seq < 1 || r->seq > EDR_MAX_RECORDS)
        return -ERANGE;                 /* the store holds seq 1..EDR_MAX_RECORDS */
    int phase = record_phase(r);
    const char *kind = phase == EDR_PHASE_FULL ? "full" : "pre";
    snprintf(tmp, sizeof tmp, "%s/event_%06u_%s.tmp", dir, r->seq, kind);
    edr_store_path(dir, r->seq, phase, fin, sizeof fin);

    /* never replace a committed record (rename() would, silently) */
    struct stat st;
    if (lstat(fin, &st) == 0)
        return -EEXIST;

    int rc = write_replace(dir, tmp, fin, r);
    if (rc == -ENOSPC && reserve_release(dir, (off_t)EDR_RESERVE_STEP * EDR_RECORD_SIZE))
        rc = write_replace(dir, tmp, fin, r);  /* the evidence partition was full */
    return rc;
}

edr_status_t edr_store_load(const char *path, edr_record_t *out)
{
    int fd = open(path, O_RDONLY);
    if (fd < 0)
        return EDR_ERR_IO;
    struct stat st;
    if (fstat(fd, &st) != 0) {
        close(fd);
        return EDR_ERR_IO;
    }
    if (st.st_size != (off_t)sizeof(*out)) {
        close(fd);
        return EDR_ERR_SIZE;
    }
    uint8_t *p = (uint8_t *)out;
    size_t left = sizeof(*out);
    while (left) {
        ssize_t n = read(fd, p, left);
        if (n <= 0) {
            if (n < 0 && errno == EINTR)
                continue;
            close(fd);
            return EDR_ERR_IO;
        }
        p += n;
        left -= (size_t)n;
    }
    close(fd);
    return EDR_OK;
}

static int cmp_u32(const void *a, const void *b)
{
    uint32_t x = *(const uint32_t *)a, y = *(const uint32_t *)b;
    return x < y ? -1 : x > y;
}

int edr_store_parse_name(const char *name, uint32_t *seq, int *phase)
{
    if (strncmp(name, "event_", 6) != 0)
        return -1;
    const char *p = name + 6;
    unsigned long v = 0;
    while (*p >= '0' && *p <= '9') {
        v = v * 10 + (unsigned long)(*p - '0');
        if (v > EDR_MAX_RECORDS)
            return -1;
        p++;
    }
    int ph;
    if (strcmp(p, "_pre.edr") == 0)
        ph = EDR_PHASE_PRE;
    else if (strcmp(p, "_full.edr") == 0)
        ph = EDR_PHASE_FULL;
    else
        return -1;
    if (v < 1)
        return -1;
    char canon[64];
    edr_store_path("", (uint32_t)v, ph, canon, sizeof canon);
    if (strcmp(canon + 1, name) != 0)   /* only the exact name we write */
        return -1;
    *seq = (uint32_t)v;
    if (phase)
        *phase = ph;
    return 0;
}

int edr_store_scan(const char *dir, uint32_t *seqs, int max)
{
    DIR *d = opendir(dir);
    if (!d)
        return -errno;
    int n = 0;
    struct dirent *e;
    while ((e = readdir(d))) {
        uint32_t s;
        if (edr_store_parse_name(e->d_name, &s, NULL) != 0)
            continue;
        if (n > 0 && seqs[n - 1] == s)
            continue;                   /* pre and full listed next to each other */
        if (n == max) {
            /* compact (pre+full twice per seq) before giving up */
            qsort(seqs, (size_t)n, sizeof(*seqs), cmp_u32);
            int w = 0;
            for (int i = 0; i < n; i++)
                if (w == 0 || seqs[i] != seqs[w - 1])
                    seqs[w++] = seqs[i];
            n = w;
            if (n == max) {             /* cannot happen: seq <= EDR_MAX_RECORDS */
                closedir(d);
                return -EOVERFLOW;
            }
        }
        seqs[n++] = s;
    }
    closedir(d);
    qsort(seqs, (size_t)n, sizeof(*seqs), cmp_u32);
    int w = 0;
    for (int i = 0; i < n; i++) {
        if (w == 0 || seqs[i] != seqs[w - 1])
            seqs[w++] = seqs[i];
    }
    return w;
}

int edr_store_cleanup_tmp(const char *dir)
{
    DIR *d = opendir(dir);
    if (!d)
        return 0;
    int removed = 0;
    struct dirent *e;
    char path[512];
    while ((e = readdir(d))) {
        size_t L = strlen(e->d_name);
        if (L > 4 && strcmp(e->d_name + L - 4, ".tmp") == 0) {
            snprintf(path, sizeof path, "%s/%s", dir, e->d_name);
            if (unlink(path) == 0)
                removed++;
        }
    }
    closedir(d);
    if (removed)
        fsync_dir(dir);
    return removed;
}

static int read_exact(const char *file, uint8_t *buf, size_t n)
{
    int fd = open(file, O_RDONLY);
    if (fd < 0)
        return -errno;
    ssize_t r = read(fd, buf, n);
    int e = errno;
    close(fd);
    if (r != (ssize_t)n)
        return r < 0 ? -e : -EIO;
    return 0;
}

int edr_pubkey_load(const char *file, uint8_t public_key[32])
{
    return read_exact(file, public_key, 32);
}

int edr_key_load_or_create(const char *dir, uint8_t secret_key[64],
                           uint8_t public_key[32])
{
    char keyf[512], pubf[512];
    snprintf(keyf, sizeof keyf, "%s/.key", dir);
    snprintf(pubf, sizeof pubf, "%s/pubkey", dir);

    uint8_t seed[32];
    int rc = read_exact(keyf, seed, 32);
    if (rc == -ENOENT) {
        rc = read_exact("/dev/urandom", seed, 32);
        if (rc != 0)
            return rc;
        int fd = open(keyf, O_WRONLY | O_CREAT | O_EXCL, 0400);
        if (fd < 0)
            return -errno;
        rc = write_all(fd, seed, 32);
        if (rc == 0 && fsync(fd) != 0)
            rc = -errno;
        close(fd);
        if (rc != 0)
            return rc;
    } else if (rc != 0) {
        return rc;
    }
    edr_keypair_from_seed(seed, secret_key, public_key);
    memset(seed, 0, sizeof seed);

    /* (re)write the public key so verifiers can pin it */
    unlink(pubf);
    int fd = open(pubf, O_WRONLY | O_CREAT | O_TRUNC, 0444);
    if (fd >= 0) {
        write_all(fd, public_key, 32);
        fsync(fd);
        close(fd);
    }
    fsync_dir(dir);
    return 0;
}

/* Tombstone one phase file. 1 = done, 0 = already a tombstone / absent. */
static int tombstone_file(const char *dir, uint32_t seq, int phase, edr_record_t *r)
{
    char tmp[512], fin[512];
    edr_store_path(dir, seq, phase, fin, sizeof fin);
    if (edr_store_load(fin, r) != EDR_OK || memcmp(r->magic, EDR_TOMB_MAGIC, 8) == 0)
        return 0;
    edr_record_tombstone(r);
    snprintf(tmp, sizeof tmp, "%s/event_%06u_%s.erase.tmp", dir, seq,
             phase == EDR_PHASE_FULL ? "full" : "pre");
    int rc = write_replace(dir, tmp, fin, r);
    return rc < 0 ? rc : 1;
}

int edr_store_tombstone(const char *dir, uint32_t seq, const uint8_t *pinned_pub)
{
    static edr_record_t r;
    char path[512];
    int present = 0, erased = 0;
    if (seq < 1 || seq > EDR_MAX_RECORDS)
        return -ERANGE;
    /* every phase file of the event must verify and be unlocked first */
    for (int phase = EDR_PHASE_PRE; phase <= EDR_PHASE_FULL; phase++) {
        edr_store_path(dir, seq, phase, path, sizeof path);
        edr_status_t st = edr_store_load(path, &r);
        if (st == EDR_ERR_IO && access(path, F_OK) != 0)
            continue;
        present++;
        if (st == EDR_OK)
            st = edr_record_check(&r, pinned_pub);
        if (st == EDR_ERASED) {
            erased++;
            continue;
        }
        if (st != EDR_OK)
            return -EBADMSG;            /* does not verify: kept as evidence */
        if (r.flags & EDR_FLAG_LOCKED)
            return -EPERM;              /* Part 563: locked events stay */
    }
    if (!present)
        return -ENOENT;
    if (erased == present)
        return -EALREADY;
    /* full first: if power fails in between, the event is half erased, still
     * verifies, and erasing it again finishes the job */
    for (int phase = EDR_PHASE_FULL; phase >= EDR_PHASE_PRE; phase--) {
        int rc = tombstone_file(dir, seq, phase, &r);
        if (rc < 0)
            return rc;
    }
    return 0;
}

int edr_store_verify_all(const char *dir, const uint8_t *pinned_pub,
                         edr_verify_cb cb, void *ctx)
{
    static uint32_t seqs[EDR_MAX_RECORDS];
    static edr_record_t r;
    int n = edr_store_scan(dir, seqs, EDR_MAX_RECORDS);
    if (n < 0)
        return 1;

    int failures = 0;
    uint8_t prev[32] = {0};
    int have_prev = 0;
    uint32_t expect_seq = 1;
    char path[512];

    for (int i = 0; i < n; i++) {
        int gap = seqs[i] != expect_seq;
        int pre_ok = 0;
        edr_store_path(dir, seqs[i], EDR_PHASE_PRE, path, sizeof path);
        edr_status_t st = edr_store_load(path, &r);
        if (st == EDR_ERR_IO) {
            /* phase 2 with no phase 1, or a hole, is not a clean absence */
            st = EDR_ERR_GAP;
            failures++;
            if (cb)
                cb(ctx, seqs[i], path, NULL, st);
        } else {
            if (st == EDR_OK)
                st = edr_record_check(&r, pinned_pub);
            if (EDR_STATUS_GOOD(st) && (r.flags & EDR_FLAG_PRE) == 0)
                st = EDR_ERR_FIELDS;
            if (EDR_STATUS_GOOD(st) && gap)
                st = EDR_ERR_GAP;
            if (EDR_STATUS_GOOD(st) && r.seq != seqs[i])
                st = EDR_ERR_FIELDS;
            if (EDR_STATUS_GOOD(st)) {
                const uint8_t zero[32] = {0};
                const uint8_t *want = have_prev ? prev : zero;
                if (memcmp(r.prev_hash, want, 32) != 0)
                    st = EDR_ERR_CHAIN;
            }
            if (!EDR_STATUS_GOOD(st))
                failures++;
            if (cb)
                cb(ctx, seqs[i], path, st == EDR_ERR_IO || st == EDR_ERR_SIZE ? NULL : &r, st);
            if (EDR_STATUS_GOOD(st))
                pre_ok = 1;
            if (st != EDR_ERR_IO && st != EDR_ERR_SIZE) {
                memcpy(prev, r.hash, 32);
                have_prev = 1;
            }
        }

        edr_store_path(dir, seqs[i], EDR_PHASE_FULL, path, sizeof path);
        if (access(path, F_OK) == 0) {
            st = edr_store_load(path, &r);
            if (st == EDR_OK)
                st = edr_record_check(&r, pinned_pub);
            if (EDR_STATUS_GOOD(st) && (r.flags & EDR_FLAG_FULL) == 0)
                st = EDR_ERR_FIELDS;
            if (EDR_STATUS_GOOD(st) && r.seq != seqs[i])
                st = EDR_ERR_FIELDS;
            if (EDR_STATUS_GOOD(st)) {
                if (!pre_ok || !have_prev || memcmp(r.prev_hash, prev, 32) != 0)
                    st = EDR_ERR_CHAIN;
            }
            if (!EDR_STATUS_GOOD(st))
                failures++;
            if (cb)
                cb(ctx, seqs[i], path, st == EDR_ERR_IO || st == EDR_ERR_SIZE ? NULL : &r, st);
            if (st != EDR_ERR_IO && st != EDR_ERR_SIZE) {
                memcpy(prev, r.hash, 32);
                have_prev = 1;
            }
        }
        expect_seq = seqs[i] + 1;
    }
    return failures;
}

const char *edr_store_classify(const char *dir, int failures)
{
    static uint32_t seqs[EDR_MAX_RECORDS];
    char path[512];
    int n;

    if (failures != 0)
        return "corrupt";
    n = edr_store_scan(dir, seqs, EDR_MAX_RECORDS);
    if (n <= 0)
        return "absent";
    edr_store_path(dir, seqs[n - 1], EDR_PHASE_FULL, path, sizeof path);
    if (access(path, F_OK) == 0)
        return "full";
    return "pre-only";
}
