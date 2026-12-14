/* SPDX-License-Identifier: Apache-2.0 */
#include "check.h"
#include "ringbuf.h"

static ringbuf_t rb;
static edr_sample_t out[EDR_PRE_SAMPLES];

int main(void)
{
    ringbuf_init(&rb);
    CHECK(ringbuf_last(&rb, out, 10) == 0);

    for (uint32_t i = 1; i <= 3; i++) {
        edr_sample_t s = { .t_ms = i * 10 };
        ringbuf_push(&rb, &s);
    }
    CHECK(ringbuf_last(&rb, out, 10) == 3);
    CHECK(out[0].t_ms == 10 && out[2].t_ms == 30);

    /* wrap well past capacity: last 500 must be the newest, oldest first */
    for (uint32_t i = 4; i <= 2000; i++) {
        edr_sample_t s = { .t_ms = i * 10 };
        ringbuf_push(&rb, &s);
    }
    CHECK(ringbuf_last(&rb, out, EDR_PRE_SAMPLES) == EDR_PRE_SAMPLES);
    CHECK(out[0].t_ms == (2000 - EDR_PRE_SAMPLES + 1) * 10);
    CHECK(out[EDR_PRE_SAMPLES - 1].t_ms == 20000);
    for (int i = 1; i < EDR_PRE_SAMPLES; i++)
        CHECK(out[i].t_ms == out[i - 1].t_ms + 10);
    CHECK_DONE();
}
