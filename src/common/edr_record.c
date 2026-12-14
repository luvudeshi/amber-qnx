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

static void body_hash(const edr_record_t *r, uint8_t out[32])
{
    crypto_blake2b(out, 32, (const uint8_t *)r, offsetof(edr_record_t, hash));
}

void edr_record_seal(edr_record_t *r, const uint8_t secret_key[64],
                     const uint8_t public_key[32])
{
    memcpy(r->signer_pub, public_key, 32);
    body_hash(r, r->hash);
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
    r->ignition_cycle = 0;
    r->time_zero_ms = 0;
    r->n_pre = 0;
    r->n_pre10 = 0;
    r->n_dv = 0;
    r->max_dv_kmh = 0.0f;
    r->max_dv_time_ms = 0;
    memset(r->pre, 0, sizeof r->pre);
    memset(r->pre10, 0, sizeof r->pre10);
    memset(r->dv_kmh, 0, sizeof r->dv_kmh);
}

static edr_status_t check_tombstone(const edr_record_t *r, const uint8_t *pinned_pub)
{
    if (r->version != EDR_VERSION)
        return EDR_ERR_VERSION;
    /* a locked record may never be erased; the data must really be gone */
    if (r->seq == 0 || (r->flags & EDR_FLAG_LOCKED) || r->n_pre || r->n_pre10 || r->n_dv ||
        r->ignition_cycle || r->time_zero_ms || r->max_dv_kmh != 0.0f || r->max_dv_time_ms ||
        !all_zero(r->pre, sizeof r->pre) || !all_zero(r->pre10, sizeof r->pre10) ||
        !all_zero(r->dv_kmh, sizeof r->dv_kmh))
        return EDR_ERR_FIELDS;
    if (crypto_eddsa_check(r->sig, r->signer_pub, r->hash, 32) != 0)
        return EDR_ERR_SIG;
    if (pinned_pub && crypto_verify32(pinned_pub, r->signer_pub) != 0)
        return EDR_ERR_KEY;
    return EDR_ERASED;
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
    body_hash(r, h);
    if (crypto_verify32(h, r->hash) != 0)
        return EDR_ERR_HASH;
    if (crypto_eddsa_check(r->sig, r->signer_pub, r->hash, 32) != 0)
        return EDR_ERR_SIG;
    if (pinned_pub && crypto_verify32(pinned_pub, r->signer_pub) != 0)
        return EDR_ERR_KEY;
    return EDR_OK;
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
