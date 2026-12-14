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

/*
 * Per-tick deadline accounting. Tick k (k = 1, 2, ...) is due at
 * start + k * period. A wake services every tick that is due by then, so each
 * tick ends up in exactly one of three bins:
 *   on time  serviced less than one period after it was due
 *   late     serviced more than one period after it was due although the
 *            caller was already waiting for it: the thread was ready but did
 *            not get the CPU (it was preempted or starved)
 *   missed   it became a period overdue while the caller was still busy with
 *            its own work (for the recorder: committing a record); the next
 *            wake services it, and the vehicle bus ring keeps its samples
 * ticks_on_time = ticks_total - ticks_late - ticks_missed.
 * The start of the schedule follows the timer's own phase: it moves back at
 * once if a pulse arrives before its tick is due by our clock, and forward
 * by at most PLAT_TICK_SLEW_NS per on-time tick, so clock-rate differences
 * between the timer and ClockCycles() do not add up to a false late tick.
 */
#define PLAT_TICK_SLEW_NS 1000ull

typedef struct {
    uint64_t total;        /* ticks due since the ticker started         */
    uint64_t late;         /* ready, but serviced over one period late   */
    uint64_t missed;       /* overdue while the caller was still busy    */
} plat_tick_stats_t;

typedef struct {
    unsigned period_ms;
    uint64_t period_ns;
    uint64_t start_ns;     /* tick k is due at start_ns + k * period_ns  */
    uint64_t due;          /* index of the newest tick serviced          */
    int      chid;         /* QNX: channel receiving the timer pulse */
    int      coid;
    void    *timer;        /* QNX: timer_t (opaque here) */
    uint64_t ticks;        /* wakes returned by plat_ticker_wait()       */
    plat_tick_stats_t stats;
} plat_ticker_t;

int plat_ticker_start(plat_ticker_t *t, unsigned period_ms, int pulse_priority);
/* Block until the next period, then account the ticks that came due (see
 * above). Returns 0, or -errno. */
int plat_ticker_wait(plat_ticker_t *t);

/* The accounting step plat_ticker_wait() runs after each wake: ready_ns is
 * when the caller started to wait, now_ns when it woke. Returns 1, or 0 for a
 * stale pulse whose tick an earlier wake already serviced (nothing counted).
 * Exposed for tests. */
int plat_ticker_account(plat_ticker_t *t, uint64_t ready_ns, uint64_t now_ns);

const char *plat_name(void);

#endif
