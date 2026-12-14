/*
 * Amber - host tool: run crash scenarios offline through the real recorder
 * code and write sealed records to a directory. Used to develop the
 * dashboard and the AI reader without a QNX target.
 *
 *   mkrecords <dir> [scenario ...]     default: frontal rear-end
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>

#include "recorder.h"
#include "scenario.h"

static recorder_t rec;

int main(int argc, char **argv)
{
    if (argc < 2) {
        fprintf(stderr, "usage: %s <dir> [scenario ...]\n", argv[0]);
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
