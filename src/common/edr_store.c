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

/* Crash-point hooks (tests/test_crashpoints.c). Built with -DEDR_FAULT and run
 * with EDR_FAULT_AT=k in the environment, the process _exit(99)s right after
 * its k-th storage call below (each open, write, fsync, rename, unlink, link
 * and ftruncate on the commit, erase, key and reserve paths), as if power were
 * lost between two syscalls. Without EDR_FAULT they are the plain calls. */
#ifdef EDR_FAULT
static long fault_n;             /* counts only while EDR_FAULT_AT is set */
static void fault_point(void)
{
    int e = errno;
    const char *v = getenv("EDR_FAULT_AT");
    long at = v ? atol(v) : 0;
    if (at > 0 && ++fault_n >= at)
        _exit(99);
    errno = e;
}
static int f_open(const char *p, int fl, mode_t m) { int r = open(p, fl, m); fault_point(); return r; }
static ssize_t f_write(int fd, const void *b, size_t n) { ssize_t r = write(fd, b, n); fault_point(); return r; }
static int f_fsync(int fd) { int r = fsync(fd); fault_point(); return r; }
static int f_rename(const char *a, const char *b) { int r = rename(a, b); fault_point(); return r; }
static int f_unlink(const char *p) { int r = unlink(p); fault_point(); return r; }
static int f_link(const char *a, const char *b) { int r = link(a, b); fault_point(); return r; }
static int f_ftruncate(int fd, off_t n) { int r = ftruncate(fd, n); fault_point(); return r; }
#define ST_OPEN(p, fl, m)   f_open(p, fl, m)
#define ST_WRITE(fd, b, n)  f_write(fd, b, n)
#define ST_FSYNC(fd)        f_fsync(fd)
#define ST_RENAME(a, b)     f_rename(a, b)
#define ST_UNLINK(p)        f_unlink(p)
#define ST_LINK(a, b)       f_link(a, b)
#define ST_FTRUNCATE(fd, n) f_ftruncate(fd, n)
#else
#define ST_OPEN(p, fl, m)   open(p, fl, m)
#define ST_WRITE(fd, b, n)  write(fd, b, n)
#define ST_FSYNC(fd)        fsync(fd)
#define ST_RENAME(a, b)     rename(a, b)
#define ST_UNLINK(p)        unlink(p)
#define ST_LINK(a, b)       link(a, b)
#define ST_FTRUNCATE(fd, n) ftruncate(fd, n)
#endif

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
        ssize_t w = ST_WRITE(fd, p, len);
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
    int dfd = ST_OPEN(dir, O_RDONLY, 0);
    if (dfd < 0)
        return -errno;
    int rc = ST_FSYNC(dfd) == 0 ? 0 : -errno;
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
    int fd = ST_OPEN(path, O_WRONLY | O_CREAT, 0600);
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
            ssize_t w = ST_WRITE(fd, zeros, n);
            if (w <= 0) {
                rc = w < 0 ? -errno : -EIO;
                break;
            }
            have += w;
        }
        if (ST_FSYNC(fd) != 0 && rc == 0)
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
    int fd = ST_OPEN(path, O_WRONLY, 0);
    if (fd < 0)
        return 0;
    struct stat st;
    int freed = 0;
    if (fstat(fd, &st) == 0 && S_ISREG(st.st_mode) && st.st_size > 0) {
        off_t left = st.st_size > bytes ? st.st_size - bytes : 0;
        if (ST_FTRUNCATE(fd, left) == 0) {
            ST_FSYNC(fd);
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
                         const void *buf, size_t len)
{
    int fd = ST_OPEN(tmp, O_WRONLY | O_CREAT | O_TRUNC, 0444);
    if (fd < 0)
        return -errno;
    int rc = write_all(fd, buf, len);
    if (rc == 0 && ST_FSYNC(fd) != 0)
        rc = -errno;
    close(fd);
    if (rc != 0) {
        ST_UNLINK(tmp);
        return rc;
    }
    if (ST_RENAME(tmp, fin) != 0) {
        rc = -errno;
        ST_UNLINK(tmp);
        return rc;
    }
    return fsync_dir(dir);
}

int edr_store_write_replace(const char *dir, const char *name, const void *buf, size_t len)
{
    char tmp[512], fin[512];
    if (!name[0] || strchr(name, '/'))
        return -EINVAL;
    if ((size_t)snprintf(fin, sizeof fin, "%s/%s", dir, name) >= sizeof fin ||
        (size_t)snprintf(tmp, sizeof tmp, "%s/%s.tmp", dir, name) >= sizeof tmp)
        return -ENAMETOOLONG;
    /* a leftover from an earlier cut is 0444: start a new file, do not reopen it */
    if (ST_UNLINK(tmp) != 0 && errno != ENOENT)
        return -errno;
    return write_replace(dir, tmp, fin, buf, len);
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

    int rc = write_replace(dir, tmp, fin, r, sizeof(*r));
    if (rc == -ENOSPC && reserve_release(dir, (off_t)EDR_RESERVE_STEP * EDR_RECORD_SIZE))
        rc = write_replace(dir, tmp, fin, r, sizeof(*r));  /* the evidence partition was full */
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
            if (ST_UNLINK(path) == 0)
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

/* The device key seed: 0, -ENOENT, -EBADMSG (not a 32-byte regular file) or -errno. */
static int load_seed(const char *file, uint8_t seed[32])
{
    int fd = open(file, O_RDONLY);
    if (fd < 0)
        return -errno;
    struct stat st;
    if (fstat(fd, &st) != 0) {
        int e = -errno;
        close(fd);
        return e;
    }
    if (!S_ISREG(st.st_mode) || st.st_size != 32) {
        close(fd);
        return -EBADMSG;
    }
    ssize_t r = read(fd, seed, 32);
    int e = errno;
    close(fd);
    if (r != 32)
        return r < 0 ? -e : -EBADMSG;
    return 0;
}

/* Does dir hold any record file? (1 also when it cannot be listed.) */
static int store_has_records(const char *dir)
{
    DIR *d = opendir(dir);
    if (!d)
        return 1;
    struct dirent *e;
    uint32_t s;
    int found = 0;
    while (!found && (e = readdir(d)))
        found = edr_store_parse_name(e->d_name, &s, NULL) == 0;
    closedir(d);
    return found;
}

/* Create <dir>/.key all-or-nothing: write .key.tmp, fsync, link() it to .key
 * (which fails rather than replace a key), remove .key.tmp, fsync the
 * directory. A power cut leaves either no .key or the complete one. */
static int create_key(const char *dir, const char *keyf, uint8_t seed[32])
{
    char tmp[512];
    snprintf(tmp, sizeof tmp, "%s/.key.tmp", dir);
    int rc = read_exact("/dev/urandom", seed, 32);
    if (rc != 0)
        return rc;
    if (ST_UNLINK(tmp) != 0 && errno != ENOENT)
        return -errno;
    int fd = ST_OPEN(tmp, O_WRONLY | O_CREAT | O_EXCL, 0400);
    if (fd < 0)
        return -errno;
    rc = write_all(fd, seed, 32);
    if (rc == 0 && ST_FSYNC(fd) != 0)
        rc = -errno;
    close(fd);
    if (rc == 0 && ST_LINK(tmp, keyf) != 0) {
        rc = -errno;
        /* no hard links on this filesystem: .key is absent, so a rename
         * cannot replace one either */
        if (rc != -EEXIST && ST_RENAME(tmp, keyf) == 0)
            rc = 0;
    }
    ST_UNLINK(tmp);
    if (rc == 0)
        rc = fsync_dir(dir);
    return rc;
}

int edr_key_load_or_create(const char *dir, uint8_t secret_key[64],
                           uint8_t public_key[32])
{
    char keyf[512], pubf[512];
    snprintf(keyf, sizeof keyf, "%s/.key", dir);
    snprintf(pubf, sizeof pubf, "%s/pubkey", dir);

    uint8_t seed[32];
    int rc = load_seed(keyf, seed);
    if (rc == -EBADMSG) {
        if (store_has_records(dir)) {
            fprintf(stderr, "edr store: fatal: %s is not a 32-byte key and %s holds records. "
                    "Refusing to make a new key: restore the key or provision a new store.\n",
                    keyf, dir);
            return -EBADMSG;
        }
        /* nothing was ever signed with it: start again */
        if (ST_UNLINK(keyf) != 0)
            return -errno;
        rc = -ENOENT;
    }
    if (rc == -ENOENT) {
        rc = create_key(dir, keyf, seed);
        if (rc == -EEXIST)              /* another process made it first */
            rc = load_seed(keyf, seed);
    }
    if (rc != 0)
        return rc;
    edr_keypair_from_seed(seed, secret_key, public_key);
    memset(seed, 0, sizeof seed);

    /* (re)write the public key so verifiers can pin it: a new file renamed
     * over the old one, so a power cut leaves the old or the new key, never
     * no pubkey or a torn one */
    uint8_t cur[32];
    if (read_exact(pubf, cur, 32) != 0 || memcmp(cur, public_key, 32) != 0) {
        rc = edr_store_write_replace(dir, "pubkey", public_key, 32);
        if (rc != 0)
            fprintf(stderr, "edr store: cannot write %s: %s\n", pubf, strerror(-rc));
    }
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
    ST_UNLINK(tmp);                     /* a 0444 leftover of an interrupted erase */
    int rc = write_replace(dir, tmp, fin, r, sizeof(*r));
    return rc < 0 ? rc : 1;
}

int edr_store_tombstone(const char *dir, uint32_t seq, const uint8_t *pinned_pub)
{
    static edr_record_t r;
    char path[512];
    int present = 0, erased = 0;
    int have[EDR_PHASE_FULL + 1] = {0}, live[EDR_PHASE_FULL + 1] = {0};
    if (seq < 1 || seq > EDR_MAX_RECORDS)
        return -ERANGE;
    /* every phase file of the event must verify and be unlocked first */
    for (int phase = EDR_PHASE_PRE; phase <= EDR_PHASE_FULL; phase++) {
        edr_store_path(dir, seq, phase, path, sizeof path);
        edr_status_t st = edr_store_load(path, &r);
        if (st == EDR_ERR_IO && access(path, F_OK) != 0)
            continue;
        present++;
        have[phase] = 1;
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
        live[phase] = 1;
    }
    if (!present)
        return -ENOENT;
    if (have[EDR_PHASE_FULL] && !have[EDR_PHASE_PRE])
        return -EBADMSG;                /* phase 2 with no phase 1 does not verify */
    if (live[EDR_PHASE_PRE] && !have[EDR_PHASE_FULL])
        return -EPERM;                  /* incomplete: power was lost mid-crash, so
                                           it may be an airbag event never locked */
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

/* 1 when event seq's phase-2 file starts with the tombstone magic. */
static int full_is_tombstone(const char *dir, uint32_t seq)
{
    char path[512];
    uint8_t magic[8];
    edr_store_path(dir, seq, EDR_PHASE_FULL, path, sizeof path);
    int fd = open(path, O_RDONLY);
    if (fd < 0)
        return 0;
    ssize_t n = read(fd, magic, sizeof magic);
    close(fd);
    return n == (ssize_t)sizeof magic && memcmp(magic, EDR_TOMB_MAGIC, 8) == 0;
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
        edr_store_path(dir, seqs[i], EDR_PHASE_FULL, path, sizeof path);
        int have_full = access(path, F_OK) == 0;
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
            /* an erase tombstones phase 2 first and needs it to exist, so a
             * phase-1 tombstone alone is an incomplete event erased behind
             * edr-mgr's back (or a phase-2 file deleted afterwards) */
            if (st == EDR_ERASED && !have_full)
                st = EDR_ERR_INCOMPLETE_ERASED;
            /* for the same reason a phase-1 tombstone next to a live phase-2
             * file was not made by an approved erase: phase 1 is sealed
             * before the lock decision, so it may be the unlocked half of a
             * locked event */
            if (st == EDR_ERASED && have_full && !full_is_tombstone(dir, seqs[i]))
                st = EDR_ERR_ERASED_BEFORE_FULL;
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
        if (have_full) {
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
