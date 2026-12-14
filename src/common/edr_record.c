/* Amber - EDR record sealing and checking.  SPDX-License-Identifier: Apache-2.0 */
#include "edr_record.h"

#include <string.h>
#include "monocypher/monocypher.h"

const char *edr_status_str(edr_status_t st)
{
    switch (st) {
    case EDR_OK:          return "PASS";
    case EDR_ERR_MAGIC:   return "not an Amber record";
    case EDR_ERR_VERSION: return "unsupported version";
    case EDR_ERR_FIELDS:  return "field values out of range";
    case EDR_ERR_HASH:    return "hash mismatch (record altered)";
    case EDR_ERR_SIG:     return "signature invalid";
    case EDR_ERR_KEY:     return "signed by an unknown key";
    case EDR_ERR_CHAIN:   return "hash chain broken (previous record altered or replaced)";
    case EDR_ERR_GAP:     return "sequence gap (a record was deleted)";
    case EDR_ERR_IO:      return "I/O error";
    case EDR_ERR_SIZE:    return "wrong size (truncated)";
    case EDR_ERASED:      return "ERASED (tombstone, chain intact)";
    case EDR_ERR_INCOMPLETE_ERASED:
        return "erased phase-1 file with no phase-2 file (an incomplete event may not be erased)";
    case EDR_ERR_ERASED_BEFORE_FULL:
        return "phase-1 file erased before phase 2 (an erase tombstones the phase-2 file first)";
    }
    return "unknown";
}

void edr_record_init(edr_record_t *r, uint32_t seq, const uint8_t prev_hash[32])
{
    memset(r, 0, sizeof(*r));
    memcpy(r->magic, EDR_MAGIC, 8);
    r->version = EDR_VERSION;
    r->seq = seq;
    r->event_type = EDR_EVENT_LONGITUDINAL;
    if (prev_hash)
        memcpy(r->prev_hash, prev_hash, 32);
}

/* BLAKE2b-256 of the data: summary fields, samples and delta-V. */
static void data_hash(const edr_record_t *r, uint8_t out[32])
{
    crypto_blake2b(out, 32, (const uint8_t *)r + EDR_HEADER_END, EDR_DATA_END - EDR_HEADER_END);
}

/* BLAKE2b-256 of the header (magic .. data_hash). The magic is hashed as
 * "AMBEREDR" whatever the file holds, so a tombstone keeps the same hash. */
static void header_hash(const edr_record_t *r, uint8_t out[32])
{
    crypto_blake2b_ctx ctx;
    crypto_blake2b_init(&ctx, 32);
    crypto_blake2b_update(&ctx, (const uint8_t *)EDR_MAGIC, 8);
    crypto_blake2b_update(&ctx, (const uint8_t *)r + 8, EDR_HEADER_END - 8);
    crypto_blake2b_final(&ctx, out);
}

void edr_record_seal(edr_record_t *r, const uint8_t secret_key[64],
                     const uint8_t public_key[32])
{
    memcpy(r->signer_pub, public_key, 32);
    data_hash(r, r->data_hash);
    header_hash(r, r->hash);
    crypto_eddsa_sign(r->sig, secret_key, r->hash, 32);
}

static int all_zero(const void *p, size_t n)
{
    const uint8_t *b = p;
    uint8_t acc = 0;
    for (size_t i = 0; i < n; i++)
        acc |= b[i];
    return acc == 0;
}

void edr_record_tombstone(edr_record_t *r)
{
    memcpy(r->magic, EDR_TOMB_MAGIC, 8);
    memset((uint8_t *)r + EDR_HEADER_END, 0, EDR_DATA_END - EDR_HEADER_END);
}

/* Header hash, signature and pinned key: the same for records and tombstones. */
static edr_status_t check_seal(const edr_record_t *r, const uint8_t *pinned_pub)
{
    uint8_t h[32];
    header_hash(r, h);
    if (crypto_verify32(h, r->hash) != 0)
        return EDR_ERR_HASH;
    if (crypto_eddsa_check(r->sig, r->signer_pub, r->hash, 32) != 0)
        return EDR_ERR_SIG;
    if (pinned_pub && crypto_verify32(pinned_pub, r->signer_pub) != 0)
        return EDR_ERR_KEY;
    return EDR_OK;
}

static edr_status_t check_tombstone(const edr_record_t *r, const uint8_t *pinned_pub)
{
    if (r->version != EDR_VERSION)
        return EDR_ERR_VERSION;
    /* a locked record may never be erased; the data must really be gone */
    if (r->seq == 0 || (r->flags & EDR_FLAG_LOCKED) ||
        !all_zero((const uint8_t *)r + EDR_HEADER_END, EDR_DATA_END - EDR_HEADER_END))
        return EDR_ERR_FIELDS;
    /* the header (seq, flags, prev_hash, data_hash ...) is exactly as sealed */
    edr_status_t st = check_seal(r, pinned_pub);
    return st == EDR_OK ? EDR_ERASED : st;
}

edr_status_t edr_record_check(const edr_record_t *r, const uint8_t *pinned_pub)
{
    if (memcmp(r->magic, EDR_TOMB_MAGIC, 8) == 0)
        return check_tombstone(r, pinned_pub);
    if (memcmp(r->magic, EDR_MAGIC, 8) != 0)
        return EDR_ERR_MAGIC;
    if (r->version != EDR_VERSION)
        return EDR_ERR_VERSION;
    if (r->n_pre > EDR_PRE_SAMPLES || r->n_pre10 > EDR_PRE10_SAMPLES ||
        r->n_dv > EDR_DV_POINTS || r->seq == 0)
        return EDR_ERR_FIELDS;

    uint8_t h[32];
    data_hash(r, h);
    if (crypto_verify32(h, r->data_hash) != 0)
        return EDR_ERR_HASH;
    return check_seal(r, pinned_pub);
}

void edr_keypair_from_seed(const uint8_t seed[32], uint8_t secret_key[64],
                           uint8_t public_key[32])
{
    uint8_t s[32];
    memcpy(s, seed, 32);          /* Monocypher wipes the seed it is given */
    crypto_eddsa_key_pair(secret_key, public_key, s);
}

void edr_hex(const uint8_t *in, size_t n, char *out)
{
    static const char d[] = "0123456789abcdef";
    for (size_t i = 0; i < n; i++) {
        out[2 * i] = d[in[i] >> 4];
        out[2 * i + 1] = d[in[i] & 15];
    }
    out[2 * n] = 0;
}
