/*
 * Amber - host tool: run crash scenarios offline through the real recorder
 * code and write sealed records to a directory. Used to develop the
 * dashboard and the AI reader without a QNX target.
 *
 *   mkrecords <dir> [scenario ...]     default: frontal rear-end
 *   mkrecords --forge-erase <dir> <seq>
 *       attack demo: rewrite event <seq>'s files in place as tombstones made
 *       without edr-mgr: magic AMBERTMB, LOCKED and AIRBAG cleared, data
 *       zeroed. edr-verify must then report the event as FAIL.
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>

#include "edr_store.h"
#include "recorder.h"
#include "scenario.h"

static recorder_t rec;
static edr_record_t forged;

static int forge_erase(const char *dir, uint32_t seq)
{
    int done = 0;
    for (int phase = EDR_PHASE_PRE; phase <= EDR_PHASE_FULL; phase++) {
        char path[512];
        edr_store_path(dir, seq, phase, path, sizeof path);
        if (edr_store_load(path, &forged) != EDR_OK)
            continue;
        uint32_t was = forged.flags;
        memcpy(forged.magic, EDR_TOMB_MAGIC, 8);
        forged.flags &= ~(EDR_FLAG_LOCKED | EDR_FLAG_AIRBAG);
        memset((uint8_t *)&forged + EDR_HEADER_END, 0, EDR_DATA_END - EDR_HEADER_END);
        /* write over the file directly, as a store writer without the key would */
        chmod(path, 0644);
        FILE *f = fopen(path, "r+b");
        if (!f || fwrite(&forged, sizeof forged, 1, f) != 1) {
            fprintf(stderr, "cannot rewrite %s: %s\n", path, strerror(errno));
            if (f)
                fclose(f);
            return 1;
        }
        fclose(f);
        chmod(path, 0444);
        printf("forged tombstone %s (flags 0x%x -> 0x%x, data zeroed, not re-signed)\n",
               path, was, forged.flags);
        done++;
    }
    if (!done) {
        fprintf(stderr, "no record files for event %u in %s\n", seq, dir);
        return 1;
    }
    return 0;
}

int main(int argc, char **argv)
{
    if (argc == 4 && strcmp(argv[1], "--forge-erase") == 0)
        return forge_erase(argv[2], (uint32_t)strtoul(argv[3], NULL, 10));
    if (argc < 2 || argv[1][0] == '-') {
        fprintf(stderr, "usage: %s <dir> [scenario ...]\n"
                "       %s --forge-erase <dir> <seq>\n", argv[0], argv[0]);
        return 2;
    }
    mkdir(argv[1], 0755);
    if (recorder_open(&rec, argv[1], 1) != 0) {
        perror("recorder_open");
        return 1;
    }
    const char *defaults[] = { "frontal", "rear-end" };
    int n = argc > 2 ? argc - 2 : 2;
    for (int k = 0; k < n; k++) {
        const char *name = argc > 2 ? argv[k + 2] : defaults[k];
        int id = -1;
        for (int i = 0; i < SCN_COUNT; i++)
            if (strcmp(scenario_name(i), name) == 0)
                id = i;
        if (id < 0) {
            fprintf(stderr, "unknown scenario %s\n", name);
            return 2;
        }
        vehicle_t v;
        vehicle_init(&v, 1234u + (uint32_t)k);
        vehicle_set_scenario(&v, (scenario_id_t)id);
        for (int i = 0; i < 1200; i++) {
            edr_sample_t s;
            vehicle_step(&v, &s);
            if (recorder_feed(&rec, &s)) {
                int rc = recorder_commit(&rec);
                printf("%-10s -> record %u %s (max dV %.1f km/h)\n", name,
                       rec.rec.seq, rc == 0 ? "committed" : "FAILED",
                       rec.rec.max_dv_kmh);
            }
        }
    }
    return 0;
}
