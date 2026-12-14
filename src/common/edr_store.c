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

void edr_store_path(const char *dir, uint32_t seq, char *out, size_t n)
{
    snprintf(out, n, "%s/event_%06u.edr", dir, seq);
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

int edr_store_commit(const char *dir, const edr_record_t *r)
{
    char tmp[512], fin[512];
    snprintf(tmp, sizeof tmp, "%s/event_%06u.tmp", dir, r->seq);
    edr_store_path(dir, r->seq, fin, sizeof fin);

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

int edr_store_scan(const char *dir, uint32_t *seqs, int max)
{
    DIR *d = opendir(dir);
    if (!d)
        return -errno;
    int n = 0;
    struct dirent *e;
    while ((e = readdir(d)) && n < max) {
        unsigned s;
        char ext[8];
        if (sscanf(e->d_name, "event_%u.%7s", &s, ext) == 2 && strcmp(ext, "edr") == 0)
            seqs[n++] = s;
    }
    closedir(d);
    qsort(seqs, (size_t)n, sizeof(*seqs), cmp_u32);
    return n;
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
        edr_store_path(dir, seqs[i], path, sizeof path);
        edr_status_t st = edr_store_load(path, &r);
        if (st == EDR_OK)
            st = edr_record_check(&r, pinned_pub);
        if (st == EDR_OK && seqs[i] != expect_seq)
            st = EDR_ERR_GAP;               /* earlier record(s) deleted */
        if (st == EDR_OK && r.seq != seqs[i])
            st = EDR_ERR_FIELDS;            /* file renamed */
        if (st == EDR_OK) {
            const uint8_t zero[32] = {0};
            const uint8_t *want = have_prev ? prev : zero;
            if (memcmp(r.prev_hash, want, 32) != 0)
                st = EDR_ERR_CHAIN;
        }
        if (st != EDR_OK)
            failures++;
        if (cb)
            cb(ctx, seqs[i], path, st == EDR_ERR_IO || st == EDR_ERR_SIZE ? NULL : &r, st);

        /* continue the chain from what is actually on disk */
        if (st != EDR_ERR_IO && st != EDR_ERR_SIZE) {
            memcpy(prev, r.hash, 32);
            have_prev = 1;
        }
        expect_seq = seqs[i] + 1;
    }
    return failures;
}
