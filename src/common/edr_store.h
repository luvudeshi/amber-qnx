/*
 * Amber - record storage on the QNX Power-Safe filesystem (fs-qnx6).
 *
 * Commit protocol for one record (crash/power-cut safe):
 *   1. write   event_NNNNNN_pre.tmp   (or _full.tmp)
 *   2. fsync   the .tmp file      -> fs-qnx6 takes a snapshot: data durable
 *   3. rename  .tmp -> .edr       -> atomic: the record appears all-or-nothing
 *   4. fsync   the directory      -> snapshot again: the rename is durable
 * fs-qnx6 is copy-on-write, so after a power cut the disk holds either the
 * previous snapshot or the new one, never a torn mix. A leftover .tmp means the
 * cut happened before step 3; edr-verify removes it ("cleanly absent").
 * A directory whose newest event has only event_N_pre.edr is Phase-1 intact,
 * which verifies. A missing event_N_pre.edr when a later event exists is a gap.
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#ifndef AMBER_EDR_STORE_H
#define AMBER_EDR_STORE_H

#include <stdint.h>
#include "edr_record.h"

#include <sys/types.h>

#define EDR_MAX_RECORDS 4096    /* seq range of a store: 1..EDR_MAX_RECORDS */

/* Space reserve: <dir>/.reserve holds EDR_RESERVE_RECORDS files' worth of
 * real (allocated) blocks. If a commit fails with ENOSPC because something
 * else filled the partition, edr_store_commit() gives back EDR_RESERVE_STEP
 * files' worth and retries once. */
#define EDR_RESERVE_NAME    ".reserve"
#define EDR_RESERVE_RECORDS 16
#define EDR_RESERVE_STEP    3

/* Write record r as event_<seq>_pre.edr or event_<seq>_full.edr, chosen by
 * EDR_FLAG_PRE / EDR_FLAG_FULL. Refuses (-EEXIST) to replace an existing file
 * and (-ERANGE) a seq outside 1..EDR_MAX_RECORDS. Returns 0 or -errno. */
int edr_store_commit(const char *dir, const edr_record_t *r);

/* Create/top up <dir>/.reserve to nrecords files. Returns 0 or -errno. */
int edr_store_reserve(const char *dir, unsigned nrecords);
off_t edr_store_reserve_bytes(const char *dir);

/* Write <dir>/<name> all-or-nothing, for small setup files (pubkey, and the
 * recorder's ignition counter): remove a leftover <name>.tmp, write
 * <name>.tmp (mode 0444 before umask), fsync it, rename() it over <name>,
 * fsync the directory. A power cut leaves the old file or the new one, never
 * a missing or torn one. name must not contain '/'. Returns 0 or -errno. */
int edr_store_write_replace(const char *dir, const char *name, const void *buf, size_t len);

/* Erase event <seq>: replace each phase file with its tombstone (atomically,
 * via the commit protocol). Every phase file must verify and be unlocked, and
 * the event must be complete: a phase-1 file with no phase-2 file means power
 * was lost mid-crash, so the event may be an airbag crash that never got its
 * LOCKED flag, and it stays as evidence.
 * 0, or -ENOENT / -EALREADY (already tombstones) / -EBADMSG (does not
 * verify) / -EPERM (locked, or incomplete) / -errno. */
int edr_store_tombstone(const char *dir, uint32_t seq, const uint8_t *pinned_pub);

/* Parse a record file name: exactly "event_%06u_pre.edr" or
 * "event_%06u_full.edr" with seq 1..EDR_MAX_RECORDS. Returns 0 and sets *seq
 * (and *phase if not NULL), or -1. */
int edr_store_parse_name(const char *name, uint32_t *seq, int *phase);

/* Load a record file. Returns EDR_OK, EDR_ERR_IO or EDR_ERR_SIZE. */
edr_status_t edr_store_load(const char *path, edr_record_t *out);

/* Sorted list of committed sequence numbers in dir. Returns count or -errno. */
int edr_store_scan(const char *dir, uint32_t *seqs, int max);

/* Remove leftover *.tmp files (interrupted commits). Returns count removed. */
int edr_store_cleanup_tmp(const char *dir);

void edr_store_path(const char *dir, uint32_t seq, int phase, char *out, size_t n);

/* Load the device key from <dir>/.key (32-byte seed, mode 0400), creating it
 * from /dev/urandom if absent: .key.tmp is written and fsynced, then link()ed
 * to .key, so .key is either absent or complete. A .key that is not exactly
 * 32 bytes is replaced only when the store holds no record; with records it
 * is a fatal error (-EBADMSG, with a message on stderr). Then writes
 * <dir>/pubkey with edr_store_write_replace() if it differs. Returns 0 / -errno. */
int edr_key_load_or_create(const char *dir, uint8_t secret_key[64],
                           uint8_t public_key[32]);

/* Read <file> containing a 32-byte public key. Returns 0 / -errno. */
int edr_pubkey_load(const char *file, uint8_t public_key[32]);

/* Verify every event in dir. Each event needs event_N_pre.edr. event_N_full.edr
 * is optional and must chain to that pre file. A later event chains to full
 * when it exists, otherwise to pre. A missing event number is a gap. A pre-only
 * event is success (phase 1 intact). A valid tombstone (EDR_ERASED, an
 * approved erase) is not a failure, except a phase-1 tombstone with no
 * phase-2 file (EDR_ERR_INCOMPLETE_ERASED) or next to a phase-2 file that is
 * not a tombstone (EDR_ERR_ERASED_BEFORE_FULL): an approved erase never leaves
 * either. Calls cb for each file. Returns the
 * number of failures (0 = everything verified). */
typedef void (*edr_verify_cb)(void *ctx, uint32_t seq, const char *path,
                              const edr_record_t *r, edr_status_t st);
int edr_store_verify_all(const char *dir, const uint8_t *pinned_pub,
                         edr_verify_cb cb, void *ctx);

/* One token for a directory already verified. `failures` is the count from
 * edr_store_verify_all. Returns "corrupt" when that count is non-zero,
 * "absent" when no event file exists, "full" when the newest event has
 * event_N_full.edr, otherwise "pre-only". */
const char *edr_store_classify(const char *dir, int failures);

#endif
