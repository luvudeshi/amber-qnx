/*
 * Amber - vehicle-sim: the simulated car.
 *
 * A 100 Hz loop (QNX timer pulse, SCHED_FIFO) steps the vehicle model and
 * publishes each sample on the shared-memory vehicle bus, where edr-recorder
 * consumes it. A low-priority telemetry thread serves a TCP stream of JSON
 * lines (20 Hz) to up to four clients at once (dashboards, scripts) and
 * accepts scenario commands from any of them:
 *   "scenario <name|id>\n"   e.g. "scenario frontal"
 *
 * Usage: vehicle-sim [-p port] [-P priority] [-s scenario]
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <pthread.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/select.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <unistd.h>

#include "platform.h"
#include "scenario.h"
#include "vehicle_bus.h"

static vehicle_bus_t *bus;
/* the 100 Hz loop's own tick accounting (platform.h), as a control for the
 * recorder's: vehicle-sim runs above the CPU 0 hog and is not pinned, so a
 * late tick here means the whole machine stalled (for example the emulator
 * on the host), not that the scheduler starved a thread */
static plat_ticker_t tk;
static volatile int pending_scenario = -1;    /* set by telemetry thread */
static volatile int cur_scenario = SCN_IDLE;
static volatile int cur_crashed;
static volatile float cur_yaw_dps;   /* model yaw rate, not in the record */

static int parse_scenario(const char *s)
{
    while (*s == ' ')
        s++;
    if (*s >= '0' && *s <= '9')
        return atoi(s);
    for (int i = 0; i < SCN_COUNT; i++) {
        size_t L = strlen(scenario_name(i));
        if (strncmp(s, scenario_name(i), L) == 0)
            return i;
    }
    return -1;
}

static int fmt_telemetry(char *buf, size_t n)
{
    edr_sample_t s;
    memset(&s, 0, sizeof s);
    vbus_latest(bus, &s);
    rec_status_t r;
    vbus_rec_load(bus, &r);
    return snprintf(buf, n,
        "{\"type\":\"tel\",\"plat\":\"%s\",\"t\":%u,\"v\":%.2f,\"ax\":%.3f,\"ay\":%.3f,"
        "\"thr\":%.1f,\"steer\":%.1f,\"brake\":%u,\"belt\":%u,\"abs\":%u,"
        "\"yaw_rate_dps\":%.1f,\"scn\":\"%s\",\"crashed\":%d,"
        "\"rec\":{\"state\":%u,\"events\":%u,\"on_time\":%u,\"late\":%u,\"failed\":%u,"
        "\"last_seq\":%u,\"seen\":%u,\"overrun\":%u,\"hb\":%u,"
        "\"ticks_total\":%u,\"ticks_late\":%u,\"ticks_missed\":%u},"
        "\"sim\":{\"ticks_total\":%u,\"ticks_late\":%u,\"ticks_missed\":%u}}\n",
        plat_name(), s.t_ms, s.speed_kmh, s.accel_long_g, s.accel_lat_g,
        s.throttle_pct, s.steering_deg, s.brake_on, s.belt_driver, s.abs_active,
        (double)cur_yaw_dps,
        scenario_name(cur_scenario), cur_crashed,
        r.state, r.events, r.commits_on_time, r.commits_late, r.commits_failed,
        r.last_seq, r.samples_seen, r.samples_overrun, r.heartbeat,
        r.ticks_total, r.ticks_late, r.ticks_missed,
        (unsigned)__atomic_load_n(&tk.stats.total, __ATOMIC_RELAXED),
        (unsigned)__atomic_load_n(&tk.stats.late, __ATOMIC_RELAXED),
        (unsigned)__atomic_load_n(&tk.stats.missed, __ATOMIC_RELAXED));
}

/* Up to TEL_CLIENTS dashboards (or scripts) at once, each with its own
 * command buffer; a client that cannot keep up is dropped. */
#define TEL_CLIENTS 4
typedef struct {
    int    fd;
    size_t in_len;
    char   in[256];
} tel_client_t;

static void tel_drop(tel_client_t *c)
{
    close(c->fd);
    c->fd = -1;
    c->in_len = 0;
}

/* read whatever a client sent; returns -1 when it hung up */
static int tel_read(tel_client_t *c)
{
    ssize_t got = read(c->fd, c->in + c->in_len, sizeof c->in - 1 - c->in_len);
    if (got == 0 || (got < 0 && errno != EAGAIN && errno != EINTR))
        return -1;
    if (got < 0)
        return 0;
    c->in_len += (size_t)got;
    c->in[c->in_len] = 0;
    char *nl;
    while ((nl = strchr(c->in, '\n'))) {
        *nl = 0;
        if (strncmp(c->in, "scenario", 8) == 0) {
            int id = parse_scenario(c->in + 8);
            if (id >= 0 && id < SCN_COUNT)
                pending_scenario = id;
        }
        size_t rest = c->in_len - (size_t)(nl + 1 - c->in);
        memmove(c->in, nl + 1, rest + 1);
        c->in_len = rest;
    }
    if (c->in_len >= sizeof c->in - 1)
        c->in_len = 0;
    return 0;
}

static void *telemetry_thread(void *arg)
{
    int port = *(int *)arg;
    int ls = socket(AF_INET, SOCK_STREAM, 0);
    if (ls < 0) {
        perror("vehicle-sim: telemetry socket");
        return NULL;
    }
    int one = 1;
    setsockopt(ls, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one);
    struct sockaddr_in a;
    memset(&a, 0, sizeof a);
    a.sin_family = AF_INET;
    a.sin_port = htons((uint16_t)port);
    a.sin_addr.s_addr = htonl(INADDR_ANY);
    if (bind(ls, (struct sockaddr *)&a, sizeof a) != 0 || listen(ls, TEL_CLIENTS) != 0) {
        perror("vehicle-sim: telemetry bind/listen");
        return NULL;
    }
    fprintf(stderr, "vehicle-sim: telemetry on tcp/%d (up to %d clients)\n", port, TEL_CLIENTS);

    tel_client_t cl[TEL_CLIENTS];
    for (int i = 0; i < TEL_CLIENTS; i++)
        cl[i].fd = -1, cl[i].in_len = 0;

    struct timeval next;
    gettimeofday(&next, NULL);
    for (;;) {
        fd_set rf;
        FD_ZERO(&rf);
        FD_SET(ls, &rf);
        int maxfd = ls;
        for (int i = 0; i < TEL_CLIENTS; i++) {
            if (cl[i].fd >= 0) {
                FD_SET(cl[i].fd, &rf);
                if (cl[i].fd > maxfd)
                    maxfd = cl[i].fd;
            }
        }
        /* wait until the next 20 Hz send, or for input */
        struct timeval now, tv;
        gettimeofday(&now, NULL);
        long wait_us = (next.tv_sec - now.tv_sec) * 1000000L + (next.tv_usec - now.tv_usec);
        if (wait_us < 0)
            wait_us = 0;
        tv.tv_sec = wait_us / 1000000L;
        tv.tv_usec = wait_us % 1000000L;
        int k = select(maxfd + 1, &rf, NULL, NULL, &tv);
        if (k < 0 && errno != EINTR) {
            sleep(1);
            continue;
        }
        if (k > 0 && FD_ISSET(ls, &rf)) {
            int c = accept(ls, NULL, NULL);
            if (c >= 0) {
                int slot = -1;
                for (int i = 0; i < TEL_CLIENTS && slot < 0; i++)
                    if (cl[i].fd < 0)
                        slot = i;
                if (slot < 0) {
                    close(c);                   /* full: refuse */
                } else {
                    setsockopt(c, IPPROTO_TCP, TCP_NODELAY, &one, sizeof one);
                    fcntl(c, F_SETFL, fcntl(c, F_GETFL) | O_NONBLOCK);
                    cl[slot].fd = c;
                    cl[slot].in_len = 0;
                }
            }
        }
        for (int i = 0; k > 0 && i < TEL_CLIENTS; i++)
            if (cl[i].fd >= 0 && FD_ISSET(cl[i].fd, &rf) && tel_read(&cl[i]) < 0)
                tel_drop(&cl[i]);

        gettimeofday(&now, NULL);
        if (now.tv_sec < next.tv_sec ||
            (now.tv_sec == next.tv_sec && now.tv_usec < next.tv_usec))
            continue;
        next.tv_usec += 50000;                  /* 20 Hz */
        if (next.tv_usec >= 1000000) {
            next.tv_sec++;
            next.tv_usec -= 1000000;
        }
        if (now.tv_sec > next.tv_sec + 1)       /* fell far behind: resync */
            next = now;

        char out[768];
        int L = fmt_telemetry(out, sizeof out);
        for (int i = 0; i < TEL_CLIENTS; i++)
            if (cl[i].fd >= 0 && send(cl[i].fd, out, (size_t)L, 0) != L)
                tel_drop(&cl[i]);
    }
    return NULL;
}

int main(int argc, char **argv)
{
    int port = 5555, prio = 20, opt;
    int start = SCN_IDLE;
    while ((opt = getopt(argc, argv, "p:P:s:")) != -1) {
        switch (opt) {
        case 'p': port = atoi(optarg); break;
        case 'P': prio = atoi(optarg); break;
        case 's': start = parse_scenario(optarg); break;
        default:
            fprintf(stderr, "usage: %s [-p port] [-P priority] [-s scenario]\n", argv[0]);
            return 2;
        }
    }
    signal(SIGPIPE, SIG_IGN);

    bus = vbus_open(1);
    if (!bus) {
        perror("vehicle-sim: vbus_open");
        return 1;
    }

    pthread_t th;
    pthread_create(&th, NULL, telemetry_thread, &port);

    int rc = plat_rt_setup(prio, 0);
    if (rc != 0)
        fprintf(stderr, "vehicle-sim: rt setup: %s\n", strerror(-rc));

    rc = plat_ticker_start(&tk, AMBER_SAMPLE_MS, prio);
    if (rc != 0) {
        fprintf(stderr, "vehicle-sim: ticker: %s\n", strerror(-rc));
        return 1;
    }

    vehicle_t v;
    vehicle_init(&v, 0xA11CEu);
    if (start > 0 && start < SCN_COUNT)
        vehicle_set_scenario(&v, (scenario_id_t)start);
    fprintf(stderr, "vehicle-sim: running on %s at %d Hz, priority %d\n",
            plat_name(), AMBER_SAMPLE_HZ, prio);

    for (;;) {
        if (plat_ticker_wait(&tk) != 0)
            continue;
        int p = pending_scenario;
        if (p >= 0) {
            pending_scenario = -1;
            vehicle_set_scenario(&v, (scenario_id_t)p);
            fprintf(stderr, "vehicle-sim: scenario %s\n", scenario_name(p));
        }
        edr_sample_t s;
        vehicle_step(&v, &s);
        vbus_publish(bus, &s);
        cur_scenario = v.id;
        cur_crashed = v.crashed;
        cur_yaw_dps = v.yaw_rate_dps;
        bus->scenario = (uint32_t)v.id;
    }
}
