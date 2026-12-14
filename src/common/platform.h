/*
 * Amber - thin platform layer.
 *
 * On QNX 8.0 this uses the native real-time services:
 *   - periodic timer delivering a PULSE to a private channel
 *     (timer_create + SIGEV_PULSE_INIT, received with MsgReceivePulse)
 *   - SCHED_FIFO priorities and mlockall() for the recorder
 *   - ClockCycles() for high-resolution timing of our own code
 * On the development host it falls back to POSIX equivalents so the same
 * programs can run on a Mac for development and testing.
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#ifndef AMBER_PLATFORM_H
#define AMBER_PLATFORM_H

#include <stdint.h>

/* monotonic time in nanoseconds */
uint64_t plat_now_ns(void);

/* Make the calling thread SCHED_FIFO at `priority` and (optionally) lock all
 * memory. Returns 0, or -errno (non-fatal on the host). */
int plat_rt_setup(int priority, int lock_memory);

typedef struct {
    unsigned period_ms;
    uint64_t next_ns;      /* host fallback */
    int      chid;         /* QNX: channel receiving the timer pulse */
    int      coid;
    void    *timer;        /* QNX: timer_t (opaque here) */
    uint64_t ticks;
} plat_ticker_t;

int plat_ticker_start(plat_ticker_t *t, unsigned period_ms, int pulse_priority);
/* Block until the next period. Returns 0, or -errno. */
int plat_ticker_wait(plat_ticker_t *t);

const char *plat_name(void);

#endif
