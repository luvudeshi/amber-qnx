/* Amber - per-tick deadline accounting (platform.c).
 * SPDX-License-Identifier: Apache-2.0 */
#include <string.h>

#include "check.h"
#include "platform.h"

#define MS 1000000ull
#define P  (10 * MS)
#define T0 (1000 * MS)              /* schedule start: tick k due at T0 + k*P */

static plat_ticker_t t;

static void reset(void)
{
    memset(&t, 0, sizeof t);
    t.period_ms = 10;
    t.period_ns = P;
    t.start_ns = T0;
}

/* the caller waits from `ready` and wakes at `now` (both relative to T0) */
static int wake(uint64_t ready, uint64_t now)
{
    return plat_ticker_account(&t, T0 + ready, T0 + now);
}

static int on_time(void)
{
    return (int)(t.stats.total - t.stats.late - t.stats.missed);
}

int main(void)
{
    /* 1. a steady loop: every tick on time */
    reset();
    for (uint64_t k = 1; k <= 1000; k++)
        CHECK(wake(k * P - 9 * MS, k * P + 50000) == 1);
    CHECK(t.stats.total == 1000 && t.stats.late == 0 && t.stats.missed == 0);
    CHECK(t.due == 1000);

    /* 2. waiting, but the CPU only comes back 35 ms after tick 3 was due:
     * ticks 3, 4 and 5 are over a period late (6 is serviced in time) */
    reset();
    CHECK(wake(0, 1 * P));
    CHECK(wake(1 * P + MS, 2 * P));
    CHECK(wake(2 * P + MS, 3 * P + 35 * MS));
    CHECK_MSG(t.stats.total == 6, "total %llu", (unsigned long long)t.stats.total);
    CHECK_MSG(t.stats.late == 3 && t.stats.missed == 0, "late %llu missed %llu",
              (unsigned long long)t.stats.late, (unsigned long long)t.stats.missed);
    CHECK(on_time() == 3);

    /* 3. the loop itself was busy (a commit after tick 2): it only started
     * to wait 27 ms after tick 2 and the pulse is serviced at once. Tick 3
     * went a period overdue (at 4P) before it was waiting: missed. Tick 4 is
     * serviced within its period: on time. */
    reset();
    CHECK(wake(0, 1 * P));
    CHECK(wake(1 * P + MS, 2 * P));
    CHECK(wake(2 * P + 27 * MS, 2 * P + 27 * MS + 20000));
    CHECK(t.stats.total == 4);
    CHECK_MSG(t.stats.missed == 1 && t.stats.late == 0, "late %llu missed %llu",
              (unsigned long long)t.stats.late, (unsigned long long)t.stats.missed);

    /* 4. busy, then preempted: waiting from 2P+12 ms (tick 3 is not yet a
     * period overdue: that happens at 4P) but woken only at 2P+45 ms.
     * Ticks 3, 4 and 5 are late (the loop was ready in time), none missed;
     * tick 6 is on time. */
    reset();
    CHECK(wake(0, 1 * P));
    CHECK(wake(1 * P + MS, 2 * P));
    CHECK(wake(2 * P + 12 * MS, 2 * P + 45 * MS));
    CHECK(t.stats.total == 6 && t.stats.late == 3 && t.stats.missed == 0);

    /* 4b. busy past tick 4's overdue point, then preempted: tick 3 missed,
     * tick 4 (overdue at 5P, after the loop was waiting at 4P+5 ms) late */
    reset();
    CHECK(wake(0, 1 * P));
    CHECK(wake(1 * P + MS, 2 * P));
    CHECK(wake(4 * P + 5 * MS, 5 * P + 5 * MS));
    CHECK(t.stats.total == 5 && t.stats.missed == 1 && t.stats.late == 1);

    /* 5. a stale pulse (its tick was serviced by the previous wake): ignored */
    reset();
    CHECK(wake(0, 1 * P + 1 * MS));       /* services tick 1 */
    CHECK(wake(1 * P + 2 * MS, 1 * P + 2 * MS + 1000) == 0);
    CHECK(t.stats.total == 1 && t.due == 1);

    /* 6. a timer phase slightly earlier than our clock: follows it, no
     * false late or missed tick */
    reset();
    for (uint64_t k = 1; k <= 1000; k++)
        CHECK(wake(k * P - 5 * MS - k * 300, k * P - k * 300) == 1);
    CHECK(t.stats.total == 1000 && t.stats.late == 0 && t.stats.missed == 0);

    /* 7. a timer slightly slower than our clock (0.5 us per tick, 50 ppm):
     * over 100 000 ticks (1000 s) the drift would reach 50 ms; the slew
     * follows it, so no tick counts as late */
    reset();
    for (uint64_t k = 1; k <= 100000; k++)
        wake(k * P + k * 500 - 5 * MS, k * P + k * 500 + 20000);
    CHECK_MSG(t.stats.total == 100000 && t.stats.late == 0 && t.stats.missed == 0,
              "total %llu late %llu missed %llu", (unsigned long long)t.stats.total,
              (unsigned long long)t.stats.late, (unsigned long long)t.stats.missed);

    /* 8. a long stall while waiting (starved below a CPU hog for 2 s):
     * every tick in it is late, and the loop is back on time after */
    reset();
    CHECK(wake(0, 1 * P));
    CHECK(wake(1 * P + MS, 1 * P + 2000 * MS));
    CHECK(t.stats.total == 201 && t.stats.late == 199 && t.stats.missed == 0);
    CHECK(wake(201 * P + MS, 202 * P + 30000));
    CHECK(t.stats.total == 202 && t.stats.late == 199);

    /* 9. the real ticker on this host: a short run with no load is on time */
    plat_ticker_t rt;
    CHECK(plat_ticker_start(&rt, 10, 0) == 0);
    for (int i = 0; i < 20; i++)
        CHECK(plat_ticker_wait(&rt) == 0);
    CHECK(rt.stats.total >= 20 && rt.ticks == 20);
    CHECK_DONE();
}
