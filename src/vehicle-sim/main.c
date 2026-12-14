/*
 * Amber - vehicle-sim: the simulated car.
 *
 * A 100 Hz loop (QNX timer pulse, SCHED_FIFO) steps the vehicle model and
 * publishes each sample on the shared-memory vehicle bus, where edr-recorder
 * consumes it. A low-priority telemetry thread serves a TCP stream of JSON
 * lines (20 Hz) for the host dashboard and accepts scenario commands:
 *   "scenario <name|id>\n"   e.g. "scenario frontal"
 *
 * Usage: vehicle-sim [-p port] [-P priority] [-s scenario]
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include <arpa/inet.h>
#include <errno.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <pthread.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/select.h>
#include <sys/socket.h>
#include <unistd.h>

#include "platform.h"
#include "scenario.h"
#include "vehicle_bus.h"

static vehicle_bus_t *bus;
static volatile int pending_scenario = -1;    /* set by telemetry thread */
static volatile int cur_scenario = SCN_IDLE;
static volatile int cur_crashed;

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
        "\"scn\":\"%s\",\"crashed\":%d,"
        "\"rec\":{\"state\":%u,\"events\":%u,\"on_time\":%u,\"late\":%u,\"failed\":%u,"
        "\"last_seq\":%u,\"last_commit_us\":%u,\"seen\":%u,\"overrun\":%u,\"hb\":%u}}\n",
        plat_name(), s.t_ms, s.speed_kmh, s.accel_long_g, s.accel_lat_g,
        s.throttle_pct, s.steering_deg, s.brake_on, s.belt_driver, s.abs_active,
        scenario_name(cur_scenario), cur_crashed,
        r.state, r.events, r.commits_on_time, r.commits_late, r.commits_failed,
        r.last_seq, r.last_commit_us, r.samples_seen, r.samples_overrun, r.heartbeat);
}

static void *telemetry_thread(void *arg)
{
    int port = *(int *)arg;
    int ls = socket(AF_INET, SOCK_STREAM, 0);
    int one = 1;
    setsockopt(ls, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one);
    struct sockaddr_in a;
    memset(&a, 0, sizeof a);
    a.sin_family = AF_INET;
    a.sin_port = htons((uint16_t)port);
    a.sin_addr.s_addr = htonl(INADDR_ANY);
    if (bind(ls, (struct sockaddr *)&a, sizeof a) != 0 || listen(ls, 2) != 0) {
        perror("vehicle-sim: telemetry bind/listen");
        return NULL;
    }
    fprintf(stderr, "vehicle-sim: telemetry on tcp/%d\n", port);

    for (;;) {
        int c = accept(ls, NULL, NULL);
        if (c < 0) {
            if (errno == EINTR)
                continue;
            sleep(1);
            continue;
        }
        setsockopt(c, IPPROTO_TCP, TCP_NODELAY, &one, sizeof one);
        char in[256];
        size_t in_len = 0;
        for (;;) {
            fd_set rf;
            FD_ZERO(&rf);
            FD_SET(c, &rf);
            struct timeval tv = { 0, 50000 };       /* 20 Hz */
            int k = select(c + 1, &rf, NULL, NULL, &tv);
            if (k > 0) {
                ssize_t got = read(c, in + in_len, sizeof in - 1 - in_len);
                if (got <= 0)
                    break;
                in_len += (size_t)got;
                in[in_len] = 0;
                char *nl;
                while ((nl = strchr(in, '\n'))) {
                    *nl = 0;
                    if (strncmp(in, "scenario", 8) == 0) {
                        int id = parse_scenario(in + 8);
                        if (id >= 0 && id < SCN_COUNT)
                            pending_scenario = id;
                    }
                    size_t rest = in_len - (size_t)(nl + 1 - in);
                    memmove(in, nl + 1, rest + 1);
                    in_len = rest;
                }
                if (in_len >= sizeof in - 1)
                    in_len = 0;
            }
            char out[768];
            int L = fmt_telemetry(out, sizeof out);
            if (send(c, out, (size_t)L, 0) != L)
                break;
        }
        close(c);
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

    plat_ticker_t tk;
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
        bus->scenario = (uint32_t)v.id;
    }
}
