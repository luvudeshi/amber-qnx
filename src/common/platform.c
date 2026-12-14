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
#ifdef __QNX__
    t->chid = ChannelCreate(_NTO_CHF_PRIVATE);
    if (t->chid < 0)
        return -errno;
    t->coid = ConnectAttach(0, 0, t->chid, _NTO_SIDE_CHANNEL, 0);
    if (t->coid < 0)
        return -errno;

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
    if (timer_settime(tid, 0, &its, NULL) != 0)
        return -errno;
#else
    (void)pulse_priority;
    t->next_ns = plat_now_ns() + (uint64_t)period_ms * 1000000ull;
#endif
    return 0;
}

int plat_ticker_wait(plat_ticker_t *t)
{
#ifdef __QNX__
    struct _pulse pulse;
    for (;;) {
        int rc = MsgReceivePulse(t->chid, &pulse, sizeof pulse, NULL);
        if (rc < 0) {
            if (errno == EINTR)
                continue;
            return -errno;
        }
        if (pulse.code == AMBER_PULSE_CODE)
            break;
    }
#else
    uint64_t now = plat_now_ns();
    if (t->next_ns > now) {
        uint64_t d = t->next_ns - now;
        struct timespec ts = { (time_t)(d / 1000000000ull), (long)(d % 1000000000ull) };
        while (nanosleep(&ts, &ts) != 0 && errno == EINTR) {}
    }
    t->next_ns += (uint64_t)t->period_ms * 1000000ull;
    if (plat_now_ns() > t->next_ns + 100ull * 1000000ull)   /* far behind: resync */
        t->next_ns = plat_now_ns() + (uint64_t)t->period_ms * 1000000ull;
#endif
    t->ticks++;
    return 0;
}
