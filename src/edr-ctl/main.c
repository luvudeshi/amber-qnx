/*
 * Amber - edr-ctl: command-line client of edr-mgr (/dev/edr) (QNX only).
 *
 *   edr-ctl [-m path] list               print /dev/edr/list
 *   edr-ctl [-m path] info [seq]          DCMD_EDR_INFO (summary or one record)
 *   edr-ctl [-m path] export <seq> <out>  copy the sealed record bytes to a file
 *   edr-ctl [-m path] erase <seq>         DCMD_EDR_ERASE (needs edr:erase; locked
 *                                         records are always refused)
 * What succeeds depends on the secpol type it runs as (edr:read / export /
 * erase); errors are printed with their errno name.
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <devctl.h>

#include "edr_mgr_api.h"
#include "edr_record.h"

static int fail(const char *what, int e)
{
    fprintf(stderr, "edr-ctl: %s: %s\n", what, strerror(e));
    return 1;
}

static int cat_to(int in, int out)
{
    char buf[4096];
    for (;;) {
        ssize_t n = read(in, buf, sizeof buf);
        if (n == 0)
            return 0;
        if (n < 0)
            return errno;
        for (ssize_t off = 0; off < n;) {
            ssize_t w = write(out, buf + off, (size_t)(n - off));
            if (w < 0)
                return errno;
            off += w;
        }
    }
}

int main(int argc, char **argv)
{
    const char *mgr = EDR_MGR_PATH;
    int opt;
    while ((opt = getopt(argc, argv, "m:")) != -1) {
        if (opt == 'm')
            mgr = optarg;
        else
            goto usage;
    }
    if (optind >= argc)
        goto usage;
    const char *cmd = argv[optind];
    const char *arg = optind + 1 < argc ? argv[optind + 1] : NULL;
    char path[256];

    if (strcmp(cmd, "list") == 0) {
        snprintf(path, sizeof path, "%s/%s", mgr, EDR_MGR_LIST_NAME);
        int fd = open(path, O_RDONLY);
        if (fd < 0)
            return fail(path, errno);
        int e = cat_to(fd, STDOUT_FILENO);
        close(fd);
        return e ? fail(path, e) : 0;
    }
    if (strcmp(cmd, "info") == 0) {
        if (arg) snprintf(path, sizeof path, "%s/%s", mgr, arg);
        else     snprintf(path, sizeof path, "%s", mgr);
        int fd = open(path, O_RDONLY);
        if (fd < 0)
            return fail(path, errno);
        edr_mgr_info_t in;
        int e = devctl(fd, DCMD_EDR_INFO, &in, sizeof in, NULL);
        close(fd);
        if (e != EOK)
            return fail("DCMD_EDR_INFO", e);
        if (arg)
            printf("record %u: %s, max dV %.1f km/h, %s\n", in.seq,
                   in.status == EDR_OK ? "verified" : edr_status_str((edr_status_t)in.status),
                   in.max_dv_kmh, (in.flags & EDR_FLAG_LOCKED) ? "LOCKED" : "unlocked");
        else
            printf("%u record(s), %u failure(s), last seq %u\n", in.nrecords, in.failures, in.seq);
        return 0;
    }
    if (strcmp(cmd, "export") == 0 && arg && optind + 2 < argc) {
        snprintf(path, sizeof path, "%s/%s", mgr, arg);
        int fd = open(path, O_RDONLY);
        if (fd < 0)
            return fail(path, errno);
        int out = open(argv[optind + 2], O_WRONLY | O_CREAT | O_EXCL, 0444);
        if (out < 0) {
            int e = errno;
            close(fd);
            return fail(argv[optind + 2], e);
        }
        int e = cat_to(fd, out);
        close(fd);
        if (fsync(out) != 0 && !e)
            e = errno;
        close(out);
        if (e)
            return fail("export", e);
        printf("exported %s -> %s\n", path, argv[optind + 2]);
        return 0;
    }
    if (strcmp(cmd, "erase") == 0 && arg) {
        uint32_t seq = (uint32_t)strtoul(arg, NULL, 10);
        int fd = open(mgr, O_RDONLY);
        if (fd < 0)
            return fail(mgr, errno);
        int e = devctl(fd, DCMD_EDR_ERASE, &seq, sizeof seq, NULL);
        close(fd);
        if (e != EOK)
            return fail("DCMD_EDR_ERASE", e);
        printf("erased record %u\n", seq);
        return 0;
    }
usage:
    fprintf(stderr, "usage: %s [-m path] list | info [seq] | export <seq> <out> | erase <seq>\n",
            argv[0]);
    return 2;
}
