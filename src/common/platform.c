/* Amber - platform layer.  SPDX-License-Identifier: Apache-2.0 */
#include "platform.h"

#include <errno.h>
#include <pthread.h>
#include <sched.h>
#include <string.h>
#include <sys/mman.h>
#include <time.h>

#ifdef __QNX__
#include <inttypes.h>
#include <signal.h>
#include <sys/neutrino.h>
#include <sys/syspage.h>
#define AMBER_PULSE_CODE (_PULSE_CODE_MINAVAIL + 1)
#endif

const char *plat_name(void)
{
#ifdef __QNX__
    return "QNX";
#else
    return "host";
#endif
}

uint64_t plat_now_ns(void)
{
#ifdef __QNX__
    static uint64_t cps;
    if (!cps)
        cps = SYSPAGE_ENTRY(qtime)->cycles_per_sec;
    uint64_t c = ClockCycles();
    return (c / cps) * 1000000000ull + ((c % cps) * 1000000000ull) / cps;
#else
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (uint64_t)ts.tv_sec * 1000000000ull + (uint64_t)ts.tv_nsec;
#endif
}

int plat_rt_setup(int priority, int lock_memory)
{
    int rc = 0;
#ifdef __QNX__
    struct sched_param sp;
    memset(&sp, 0, sizeof sp);
    sp.sched_priority = priority;
    int e = pthread_setschedparam(pthread_self(), SCHED_FIFO, &sp);
    if (e != 0)
        rc = -e;
    if (lock_memory && mlockall(MCL_CURRENT | MCL_FUTURE) != 0 && rc == 0)
        rc = -errno;
#else
    (void)priority;
    (void)lock_memory;       /* host build: best effort only */
#endif
    return rc;
}

int plat_ticker_start(plat_ticker_t *t, unsigned period_ms, int pulse_priority)
{
    memset(t, 0, sizeof(*t));
    t->period_ms = period_ms;
    t->period_ns = (uint64_t)period_ms * 1000000ull;
#ifdef __QNX__
    t->chid = ChannelCreate(_NTO_CHF_PRIVATE);
    if (t->chid < 0)
        return -errno;
    t->coid = ConnectAttach(0, 0, t->chid, _NTO_SIDE_CHANNEL, 0);
    if (t->coid < 0)
        return -errno;

    /* The pulse carries the caller's priority: the receiving thread runs at
     * it, so edr-recorder -P <prio> moves the whole loop, pulse included. */
    struct sigevent ev;
    SIGEV_PULSE_INIT(&ev, t->coid, pulse_priority, AMBER_PULSE_CODE, 0);
    static timer_t tid;
    if (timer_create(CLOCK_MONOTONIC, &ev, &tid) != 0)
        return -errno;
    t->timer = &tid;

    struct itimerspec its;
    memset(&its, 0, sizeof its);
    its.it_value.tv_nsec = (long)period_ms * 1000000L;
    its.it_interval.tv_nsec = (long)period_ms * 1000000L;
    t->start_ns = plat_now_ns();
    if (timer_settime(tid, 0, &its, NULL) != 0)
        return -errno;
#else
    (void)pulse_priority;
    t->start_ns = plat_now_ns();
#endif
    return 0;
}

/* Returns 1 if the wake was accounted, 0 if it was a stale pulse for a tick
 * that an earlier wake already serviced (the caller should wait again). */
static int ticker_account(plat_ticker_t *t, uint64_t ready, uint64_t now)
{
    const uint64_t P = t->period_ns;
    uint64_t next_due = t->start_ns + (t->due + 1) * P;
    if (now < next_due) {
        if (next_due - now > P / 2)
            return 0;                 /* its tick was serviced already */
        /* a pulse slightly before its tick is due by our clock: the timer's
         * phase is earlier than we thought; follow it */
        uint64_t back = next_due - now;
        t->start_ns = back < t->start_ns ? t->start_ns - back : 0;
    }
    uint64_t D = now > t->start_ns ? (now - t->start_ns) / P : 0;
    if (D < t->due + 1)
        D = t->due + 1;

    uint64_t overdue = D - t->due - 1;        /* ticks due+1 .. D-1 */
    if (overdue) {
        /* tick k became a period overdue at start + (k + 1) * P. If the caller
         * was not waiting yet at that moment, its own work made it late. */
        uint64_t R = ready > t->start_ns ? (ready - t->start_ns) / P : 0;
        uint64_t missed = 0;
        if (R >= 1 && R - 1 > t->due) {
            uint64_t hi = R - 1 < D - 1 ? R - 1 : D - 1;
            missed = hi - t->due;
        }
        t->stats.missed += missed;
        t->stats.late += overdue - missed;
    } else {
        /* on time: follow a timer that runs slightly slow against our clock */
        uint64_t lat = now - (t->start_ns + D * P);
        if (lat < P / 10)
            t->start_ns += lat < PLAT_TICK_SLEW_NS ? lat : PLAT_TICK_SLEW_NS;
    }
    t->stats.total += D - t->due;
    t->due = D;
    return 1;
}

int plat_ticker_account(plat_ticker_t *t, uint64_t ready_ns, uint64_t now_ns)
{
    return ticker_account(t, ready_ns, now_ns);
}

int plat_ticker_wait(plat_ticker_t *t)
{
    uint64_t ready = plat_now_ns();
#ifdef __QNX__
    struct _pulse pulse;
    for (;;) {
        int rc = MsgReceivePulse(t->chid, &pulse, sizeof pulse, NULL);
        if (rc < 0) {
            if (errno == EINTR)
                continue;
            return -errno;
        }
        if (pulse.code != AMBER_PULSE_CODE)
            continue;
        /* Drain the pulses that piled up while we were busy or preempted: the
         * accounting is by time, so they would only cause extra wakes. */
        for (;;) {
            if (TimerTimeout(CLOCK_MONOTONIC, _NTO_TIMEOUT_RECEIVE, NULL, NULL, NULL) == -1)
                break;
            if (MsgReceivePulse(t->chid, &pulse, sizeof pulse, NULL) < 0)
                break;                      /* ETIMEDOUT: the queue is empty */
        }
        if (ticker_account(t, ready, plat_now_ns()))
            break;
    }
#else
    uint64_t due = t->start_ns + (t->due + 1) * t->period_ns;
    uint64_t now = plat_now_ns();
    if (due > now) {
        uint64_t d = due - now;
        struct timespec ts = { (time_t)(d / 1000000000ull), (long)(d % 1000000000ull) };
        while (nanosleep(&ts, &ts) != 0 && errno == EINTR) {}
    }
    (void)ticker_account(t, ready, plat_now_ns());
#endif
    t->ticks++;
    return 0;
}
