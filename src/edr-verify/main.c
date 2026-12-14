/*
 * Amber - edr-verify: check every stored record and the hash chain.
 *
 *   edr-verify [-d dir] [-k pubkey] [-K] [-c] [-j]
 *     -d dir     record directory (default /data/edr)
 *     -k file    pin the recorder public key (default <dir>/pubkey if present)
 *     -K         require a pinned key: a store that holds records but has no
 *                key to pin is a failure, not a pass (used at boot)
 *     -c         clean: remove leftover .tmp files from interrupted commits
 *     -j         JSON output with full record contents (for host tools;
 *                the writer is src/common/edr_json.c)
 *
 * Exit status: 0 if every record verified, 1 otherwise, 2 for a usage error
 * or a key file that cannot be read.
 * A verified directory is one of three outcomes: cleanly absent, phase-1
 * intact, or full intact. Any torn file or broken chain is corrupt.
 * Runs at boot on the target (startup script) and on the host.
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include <dirent.h>
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include "edr_json.h"
#include "edr_store.h"

static void cb(void *ctx, uint32_t seq, const char *path, const edr_record_t *r,
               edr_status_t st)
{
    (void)ctx;
    (void)seq;
    const char *base = strrchr(path, '/') ? strrchr(path, '/') + 1 : path;
    if (st == EDR_OK && r)
        printf("%-18s PASS  max dV %7.1f km/h  %s\n", base, r->max_dv_kmh,
               (r->flags & EDR_FLAG_LOCKED) ? "locked (airbag)" : "");
    else if (st == EDR_ERASED)
        printf("%-18s PASS  %s\n", base, edr_status_str(st));
    else
        printf("%-18s FAIL  %s\n", base, edr_status_str(st));
}

int main(int argc, char **argv)
{
    const char *dir = "/data/edr";
    const char *keyfile = NULL;
    int clean = 0, json = 0, require_key = 0, opt;
    while ((opt = getopt(argc, argv, "d:k:Kcj")) != -1) {
        switch (opt) {
        case 'd': dir = optarg; break;
        case 'k': keyfile = optarg; break;
        case 'K': require_key = 1; break;
        case 'c': clean = 1; break;
        case 'j': json = 1; break;
        default:
            fprintf(stderr, "usage: %s [-d dir] [-k pubkey] [-K] [-c] [-j]\n", argv[0]);
            return 2;
        }
    }

    DIR *d = opendir(dir);
    if (!d) {
        int e = errno;
        fprintf(stderr, "edr-verify: cannot read %s: %s\n", dir, strerror(e));
        if (json)
            edr_json_error(stdout, dir, strerror(e));
        return 1;
    }
    closedir(d);

    int removed = clean ? edr_store_cleanup_tmp(dir) : 0;

    uint8_t pub[32];
    const uint8_t *pin = NULL;
    char def[512];
    snprintf(def, sizeof def, "%s/pubkey", dir);
    if (!keyfile && access(def, F_OK) == 0)
        keyfile = def;
    if (keyfile) {
        if (edr_pubkey_load(keyfile, pub) != 0) {
            fprintf(stderr, "edr-verify: cannot read key %s\n", keyfile);
            if (json)
                edr_json_error(stdout, dir, "cannot read the public key file");
            return 2;
        }
        pin = pub;
    }

    if (json) {
        int failures = edr_json_verify(stdout, dir, pin, require_key, removed);
        return failures ? 1 : 0;
    }

    if (clean)
        printf("edr-verify: removed %d interrupted commit(s)\n", removed);
    int failures = edr_store_verify_all(dir, pin, cb, NULL);
    const char *token = edr_store_classify(dir, failures);
    if (require_key && !pin && strcmp(token, "absent") != 0) {
        printf("%-18s FAIL  no pinned key (-K): records were checked only against the key inside them\n",
               "pubkey");
        failures++;
        token = edr_store_classify(dir, failures);
    }
    const char *words = "corrupt";
    if (strcmp(token, "absent") == 0)
        words = "cleanly absent";
    else if (strcmp(token, "pre-only") == 0)
        words = "phase-1 intact";
    else if (strcmp(token, "full") == 0)
        words = "full intact";

    if (failures)
        printf("edr-verify: FAILED (%d failure%s)\n", failures, failures == 1 ? "" : "s");
    else if (strcmp(token, "absent") == 0)
        printf("edr-verify: no records\n");
    else
        printf("edr-verify: ALL RECORDS VERIFIED\n");
    printf("outcome: %s\n", words);
    return failures ? 1 : 0;
}
