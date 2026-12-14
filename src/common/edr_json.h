/*
 * Amber - the JSON that edr-verify -j prints (host tools, the dashboard and
 * the AI reader read it). Kept out of edr-verify's main.c so tests and the
 * fuzzer can link it.
 *
 * Safe on any input: strings are JSON-escaped, a float that is not finite is
 * printed as null, and the sample counts are clamped to the array sizes, so a
 * record that fails verification can never make the writer read past it.
 *
 * Document:
 *   {"dir", "tmp_removed", "key_pinned", "key_required", ["error"],
 *    "records":[entry...], "failures", "outcome"}
 * Entry (one per file, in chain order):
 *   seq, phase ("pre"/"full"), file, status, ok, erased, and, when the file
 *   loaded and its magic and version are right, the body:
 *   version, event_type, locked, airbag, complete_file, ignition_cycle,
 *   time_zero_ms, max_dv_kmh, max_dv_time_ms, time_to_deploy_ms, hash,
 *   prev_hash, data_hash, signer, dv_kmh[],
 *   pre{n, t_ms, speed_kmh, accel_long_g, accel_lat_g, throttle_pct,
 *       steering_deg, brake_on, belt_driver, abs_active, airbag_lamp},
 *   pre10{the same keys}.
 * Every number may be null (not finite). ok is false for every failed file;
 * its body (if any) is untrusted.
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#ifndef AMBER_EDR_JSON_H
#define AMBER_EDR_JSON_H

#include <stdint.h>
#include <stdio.h>
#include "edr_record.h"

/* "s" with ", \ and control characters escaped. */
void edr_json_str(FILE *f, const char *s);

/* v with `decimals` digits, or null when v is NaN or infinite. */
void edr_json_num(FILE *f, double v, int decimals);

/* First delta-V point with |dv| >= EDR_AIRBAG_DV_KMH, in ms after time zero,
 * or -1 when there is none. Reads at most EDR_DV_POINTS points. */
int edr_json_time_to_deploy_ms(const edr_record_t *r);

/* One entry object (no separator). r may be NULL (file missing or torn). */
void edr_json_entry(FILE *f, uint32_t seq, const char *path, const edr_record_t *r,
                    edr_status_t st);

/* Verify dir and print the whole document plus a newline. pin may be NULL.
 * require_key: with no pin and at least one record file, add one failure and
 * "error" (edr-verify -K). Returns the failure count. */
int edr_json_verify(FILE *f, const char *dir, const uint8_t *pin, int require_key,
                    int tmp_removed);

/* The document for a directory that could not be checked at all. */
void edr_json_error(FILE *f, const char *dir, const char *error);

#endif
