/* Record sealing: hash and signature detect any change.
 * SPDX-License-Identifier: Apache-2.0 */
#include "check.h"
#include "edr_record.h"

static edr_record_t r, copy;

int main(void)
{
    uint8_t seed[32], sk[64], pk[32], sk2[64], pk2[32];
    for (int i = 0; i < 32; i++) seed[i] = (uint8_t)i;
    edr_keypair_from_seed(seed, sk, pk);
    CHECK(seed[5] == 5);                       /* seed left intact */
    seed[0] ^= 1;
    edr_keypair_from_seed(seed, sk2, pk2);

    edr_record_init(&r, 1, NULL);
    r.n_pre = 3;
    r.pre[0].speed_kmh = 87.0f;
    r.n_dv = EDR_DV_POINTS;
    r.dv_kmh[25] = -34.0f;
    edr_record_seal(&r, sk, pk);

    CHECK(edr_record_check(&r, NULL) == EDR_OK);
    CHECK(edr_record_check(&r, pk) == EDR_OK);
    CHECK(edr_record_check(&r, pk2) == EDR_ERR_KEY);

    copy = r; copy.pre[0].speed_kmh = 60.0f;   /* alter evidence */
    CHECK(edr_record_check(&copy, pk) == EDR_ERR_HASH);

    copy = r; copy.sig[10] ^= 0x40;            /* forge signature */
    CHECK(edr_record_check(&copy, pk) == EDR_ERR_SIG);

    copy = r;                                  /* re-hash after alteration */
    copy.dv_kmh[25] = -10.0f;                  /* ...but signer key is ours */
    edr_record_seal(&copy, sk2, pk2);          /* attacker's own key */
    CHECK(edr_record_check(&copy, NULL) == EDR_OK);      /* self-consistent */
    CHECK(edr_record_check(&copy, pk) == EDR_ERR_KEY);   /* pinned key catches it */

    copy = r; memcpy(copy.magic, "XXXXXXXX", 8);
    CHECK(edr_record_check(&copy, pk) == EDR_ERR_MAGIC);

    /* format v3: the header hash binds the flags and data_hash, data_hash the data */
    copy = r; copy.flags ^= EDR_FLAG_LOCKED;
    CHECK(edr_record_check(&copy, pk) == EDR_ERR_HASH);
    copy = r; copy.data_hash[0] ^= 1;
    CHECK(edr_record_check(&copy, pk) == EDR_ERR_HASH);
    copy = r; copy.time_zero_ms += 10;
    CHECK(edr_record_check(&copy, pk) == EDR_ERR_HASH);
    copy = r; copy.version = 2;                  /* version 2 is not read */
    CHECK(edr_record_check(&copy, pk) == EDR_ERR_VERSION);
    /* an honest tombstone keeps the header hash and so verifies */
    copy = r; edr_record_tombstone(&copy);
    CHECK(edr_record_check(&copy, pk) == EDR_ERASED);
    CHECK(copy.n_pre == 0 && copy.dv_kmh[25] == 0.0f && copy.seq == 1);
    CHECK_DONE();
}
