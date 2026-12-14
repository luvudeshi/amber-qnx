/*
 * Amber - EDR record format, sealing (hash chain + signature) and checking.
 *
 * Each record is a fixed-size little-endian binary blob:
 *   header | data (summary, 500 samples at 100 Hz, 200 at 10 Hz, 26 delta-V points) | hash | sig
 * Phase 1 (event_N_pre.edr) is sealed at the trigger. Phase 2 (event_N_full.edr)
 * is the same event plus the 250 ms pulse, and its prev_hash is phase 1's hash.
 *
 *   data_hash = BLAKE2b-256(the data: time_zero_ms .. dv_kmh)
 *   hash      = BLAKE2b-256(the header: magic .. data_hash), with magic taken
 *               as "AMBEREDR". It covers seq, flags, ignition_cycle and
 *               prev_hash (so the records form a hash chain: altering or
 *               deleting any record breaks every later link), and data_hash
 *               (so the data).
 *   sig       = EdDSA (Curve25519 + BLAKE2b, Monocypher) over `hash`, made with
 *               the recorder's device key; proves the record came from the recorder.
 *
 * An erase (tombstone) zeroes the data but keeps the header, hash and sig, so
 * the header hash can still be recomputed: a tombstone cannot change seq,
 * flags (for example clear LOCKED), ignition_cycle, prev_hash or data_hash.
 *
 * Version 3. Version 2 hashed the whole body in one pass, so once a tombstone
 * had zeroed the data its flags were no longer bound. Version 2 files are not
 * read: the evidence disk is provisioned afresh for version 3.
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#ifndef AMBER_EDR_RECORD_H
#define AMBER_EDR_RECORD_H

#include <stddef.h>
#include <stdint.h>
#include "edr_types.h"

#define EDR_MAGIC        "AMBEREDR"
#define EDR_TOMB_MAGIC   "AMBERTMB"  /* an erased record (tombstone), see below */
#define EDR_VERSION      3u

#define EDR_FLAG_LOCKED  0x1u   /* may never be overwritten (airbag event) */
#define EDR_FLAG_AIRBAG  0x2u   /* simulated frontal airbag deployment     */
#define EDR_FLAG_PRE     0x4u   /* phase 1: pre-crash buffer at the trigger */
#define EDR_FLAG_FULL    0x8u   /* phase 2: pre-crash buffer plus the pulse */

#define EDR_EVENT_LONGITUDINAL 1u

typedef struct {
    /* ---- header: hashed directly, kept by a tombstone ---- */
    char         magic[8];        /* "AMBEREDR", or "AMBERTMB" once erased   */
    uint32_t     version;
    uint32_t     seq;             /* 1, 2, 3, ... no gaps                    */
    uint32_t     event_type;
    uint32_t     flags;
    uint32_t     ignition_cycle;
    uint8_t      prev_hash[32];   /* hash of the previous file in the chain  */
    uint8_t      signer_pub[32];  /* recorder public key                     */
    uint8_t      data_hash[32];   /* BLAKE2b-256 of the data below           */
    /* ---- data: covered by data_hash, zeroed by a tombstone ---- */
    uint32_t     time_zero_ms;    /* sim time of event time zero             */
    uint32_t     n_pre;           /* valid entries in pre[] (oldest first)   */
    uint32_t     n_pre10;         /* valid entries in pre10[] (oldest first) */
    uint32_t     n_dv;            /* valid entries in dv_kmh[]               */
    float        max_dv_kmh;      /* signed value of largest |delta-V|       */
    uint32_t     max_dv_time_ms;  /* ms after time zero                      */
    edr_sample_t pre[EDR_PRE_SAMPLES];     /* last 5 s at 100 Hz             */
    edr_sample_t pre10[EDR_PRE10_SAMPLES]; /* last 20 s at 10 Hz             */
    float        dv_kmh[EDR_DV_POINTS]; /* cumulative delta-V at 0,10..250 ms */
    /* ---- seal ---- */
    uint8_t      hash[32];
    uint8_t      sig[64];
} edr_record_t;

#define EDR_RECORD_SIZE 19948u
#define EDR_HEADER_END  offsetof(edr_record_t, time_zero_ms)  /* header: [0, here)          */
#define EDR_DATA_END    offsetof(edr_record_t, hash)          /* data: [EDR_HEADER_END, here) */
_Static_assert(sizeof(edr_record_t) == EDR_RECORD_SIZE, "record layout changed");
_Static_assert(offsetof(edr_record_t, hash) == EDR_RECORD_SIZE - 96, "hash offset");
_Static_assert(offsetof(edr_record_t, data_hash) + 32 == offsetof(edr_record_t, time_zero_ms),
               "data_hash must end the header");

typedef enum {
    EDR_OK = 0,
    EDR_ERR_MAGIC,      /* not an Amber record                    */
    EDR_ERR_VERSION,
    EDR_ERR_FIELDS,     /* counts out of range                    */
    EDR_ERR_HASH,       /* contents altered after sealing         */
    EDR_ERR_SIG,        /* signature invalid                      */
    EDR_ERR_KEY,        /* signed by a key other than the pinned  */
    EDR_ERR_CHAIN,      /* prev_hash does not match prior record  */
    EDR_ERR_GAP,        /* a sequence number is missing (deleted) */
    EDR_ERR_IO,
    EDR_ERR_SIZE,       /* truncated / wrong length               */
    EDR_ERASED,         /* NOT a failure: a valid tombstone       */
    EDR_ERR_INCOMPLETE_ERASED, /* store check: a phase-1 tombstone with no
                                  phase-2 file (an incomplete event may
                                  not be erased)                      */
    EDR_ERR_ERASED_BEFORE_FULL, /* store check: a phase-1 tombstone while
                                   the phase-2 file is not one (an erase
                                   tombstones phase 2 first)          */
} edr_status_t;

/* A good record or a valid tombstone: the chain continues through it. */
#define EDR_STATUS_GOOD(st) ((st) == EDR_OK || (st) == EDR_ERASED)

const char *edr_status_str(edr_status_t st);

/* Fill magic/version/seq/prev_hash and zero the rest. */
void edr_record_init(edr_record_t *r, uint32_t seq, const uint8_t prev_hash[32]);

/* Set signer_pub, compute data_hash, then the header hash, then sign the hash. */
void edr_record_seal(edr_record_t *r, const uint8_t secret_key[64],
                     const uint8_t public_key[32]);

/* Check one record on its own (magic, version, fields, data hash, header
 * hash, signature). If pinned_pub is non-NULL the signer must be that key.
 * A tombstone must have all its data zeroed, must not be LOCKED, and its
 * header hash (which binds flags and data_hash) must still match. */
edr_status_t edr_record_check(const edr_record_t *r, const uint8_t *pinned_pub);

/* Turn a sealed, UNLOCKED record into a tombstone (this is what an approved
 * erase does): magic AMBERTMB and the data (summary fields, samples, delta-V)
 * zeroed, while the rest of the header (seq, flags, ignition_cycle, prev_hash,
 * signer_pub, data_hash) and hash and sig are kept. The header hash can still
 * be recomputed and the signature over it still verifies, and the next file's
 * prev_hash still points at it, so the hash chain and the sequence stay intact
 * (deleting the file would break both). A tombstone needs no key, so it shows
 * which record was erased, not who authorised the erase.
 * edr_record_check() returns EDR_ERASED for a valid tombstone. */
void edr_record_tombstone(edr_record_t *r);

/* Derive a device key pair from a 32-byte seed (seed is not modified). */
void edr_keypair_from_seed(const uint8_t seed[32], uint8_t secret_key[64],
                           uint8_t public_key[32]);

void edr_hex(const uint8_t *in, size_t n, char *out /* 2n+1 */);

#endif
