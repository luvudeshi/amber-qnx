/*
 * Amber - fixed-size pre-crash ring buffer. No allocation; safe to use from
 * the real-time recorder loop.
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#ifndef AMBER_RINGBUF_H
#define AMBER_RINGBUF_H

#include <stdint.h>
#include "edr_types.h"

#define RINGBUF_CAP 512   /* >= EDR_PRE_SAMPLES */

typedef struct {
    edr_sample_t buf[RINGBUF_CAP];
    uint32_t     head;    /* next write position */
    uint32_t     count;   /* valid samples, <= RINGBUF_CAP */
} ringbuf_t;

void ringbuf_init(ringbuf_t *rb);
void ringbuf_push(ringbuf_t *rb, const edr_sample_t *s);

/* Copy the most recent n samples, oldest first, into out.
 * Returns how many were copied (< n if fewer are available). */
uint32_t ringbuf_last(const ringbuf_t *rb, edr_sample_t *out, uint32_t n);

#endif
