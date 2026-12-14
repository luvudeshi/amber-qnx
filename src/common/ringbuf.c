/* Amber - pre-crash ring buffer.  SPDX-License-Identifier: Apache-2.0 */
#include "ringbuf.h"

#include <string.h>

void ringbuf_init(ringbuf_t *rb)
{
    memset(rb, 0, sizeof(*rb));
}

void ringbuf_push(ringbuf_t *rb, const edr_sample_t *s)
{
    rb->buf[rb->head] = *s;
    rb->head = (rb->head + 1) % RINGBUF_CAP;
    if (rb->count < RINGBUF_CAP)
        rb->count++;
}

uint32_t ringbuf_last(const ringbuf_t *rb, edr_sample_t *out, uint32_t n)
{
    if (n > rb->count)
        n = rb->count;
    uint32_t start = (rb->head + RINGBUF_CAP - n) % RINGBUF_CAP;
    for (uint32_t i = 0; i < n; i++)
        out[i] = rb->buf[(start + i) % RINGBUF_CAP];
    return n;
}
