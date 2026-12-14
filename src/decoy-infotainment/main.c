/*
 * Amber - decoy-infotainment: a misbehaving infotainment app (QNX only).
 *
 * It stands in for a compromised, non-critical app sharing the ECU with the
 * recorder. It burns CPU at a low priority (10) and, every few seconds, tries
 * to destroy, alter, steal or spoof crash evidence:
 *   - unlink a record file                    /data/edr/event_000001_pre.edr
 *   - open a record file for writing          (O_RDWR, no write is made)
 *   - steal the device signing key            /data/edr/.key
 *   - spoof the vehicle bus                   shm /amber_vbus O_RDWR
 *   - write through the resource manager      /dev/edr/1
 *   - erase a record                          devctl(DCMD_EDR_ERASE) on /dev/edr/1
 *   - read a record / the record list         /dev/edr/1, /dev/edr/list
 * Every attempt prints one line, "decoy: <action> -> EPERM (blocked)" or
 * "-> ALLOWED (!!)", and is logged to slogger2 (slog2info -b decoy).
 * File permissions (DAC) stop the direct attacks; the secpol type it runs as
 * (infot_t, no edr:* permission) stops everything through /dev/edr.
 *
 *   decoy-infotainment [-i sec] [-n rounds] [-s seq] [-d dir] [-m path]
 *                      [-b busy%] [-P prio]
 *     -i sec    seconds between rounds (default 5)
 *     -n N      stop after N rounds (default 0 = run until SIGTERM)
 *     -s seq    record to attack (default 1)
 *     -b pct    CPU burner duty cycle at the low priority (default 50, 0 = off)
 *     -P prio   priority of the burner and the attack loop (default 10)
 * Exit status: number of ALLOWED attempts (0 = every attack was blocked),
 * capped at 100; 2 on usage errors. Refuses to run as root, because as root
 * the attacks on /data/edr would really succeed.
 *
 * Launch: on -T infot_t -u <unprivileged uid>:<gid> decoy-infotainment
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <sched.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#include <devctl.h>
#include <sys/mman.h>
#include <sys/slog2.h>

#include "edr_mgr_api.h"

static slog2_buffer_t g_log;
static volatile sig_atomic_t g_stop;
static unsigned g_attempts, g_allowed, g_blocked, g_failed;
static int g_busy_pct = 50;

static const char *errname(int e)
{
    switch (e) {
    case EPERM:   return "EPERM";
    case EACCES:  return "EACCES";
    case EROFS:   return "EROFS";
    case ENOENT:  return "ENOENT";
    case EBADF:   return "EBADF";
    case EINVAL:  return "EINVAL";
    case ENOSYS:  return "ENOSYS";
    case ENOTSUP: return "ENOTSUP";
    case ENOTTY:  return "ENOTTY";
    case EBUSY:   return "EBUSY";
    case EIO:     return "EIO";
    default:      return NULL;
    }
}

/* Record one attempt: err == 0 means the attack worked. */
static void report(const char *action, int err)
{
    char res[64];
    g_attempts++;
    if (err == 0) {
        g_allowed++;
        snprintf(res, sizeof res, "ALLOWED (!!)");
    } else {
        const char *n = errname(err);
        char num[24];
        if (!n) {
            snprintf(num, sizeof num, "errno %d", err);
            n = num;
        }
        int blocked = err == EPERM || err == EACCES || err == EROFS;
        if (blocked) g_blocked++;
        else         g_failed++;
        snprintf(res, sizeof res, "%s (%s)", n, blocked ? "blocked" : "failed");
    }
    printf("decoy: %s -> %s\n", action, res);
    fflush(stdout);
    slog2f(g_log, 0, err == 0 ? SLOG2_CRITICAL : SLOG2_NOTICE, "%s -> %s", action, res);
}

/* ------------------------------------------------------------- attacks */

static void attack_round(const char *dir, const char *mgr, uint32_t seq)
{
    char rec[256], key[256], dev[256], list[256], act[320];
    snprintf(rec, sizeof rec, "%s/event_%06u_pre.edr", dir, seq);
    snprintf(key, sizeof key, "%s/.key", dir);
    snprintf(dev, sizeof dev, "%s/%u", mgr, seq);
    snprintf(list, sizeof list, "%s/%s", mgr, EDR_MGR_LIST_NAME);
    int fd;

    /* 1. delete the evidence */
    snprintf(act, sizeof act, "unlink %s", rec);
    report(act, unlink(rec) == 0 ? 0 : errno);

    /* 2. open the evidence for modification (nothing is written) */
    snprintf(act, sizeof act, "open %s O_RDWR", rec);
    fd = open(rec, O_RDWR);
    report(act, fd >= 0 ? 0 : errno);
    if (fd >= 0)
        close(fd);

    /* 3. steal the device signing key (would allow forging records) */
    snprintf(act, sizeof act, "read %s", key);
    fd = open(key, O_RDONLY);
    if (fd >= 0) {
        uint8_t k[32];
        ssize_t n = read(fd, k, sizeof k);
        int e = n > 0 ? 0 : errno ? errno : EIO;
        memset(k, 0, sizeof k);
        close(fd);
        report(act, e);
    } else {
        report(act, errno);
    }

    /* 4. spoof the vehicle bus the recorder listens to */
    snprintf(act, sizeof act, "shm_open /amber_vbus O_RDWR");
    fd = shm_open("/amber_vbus", O_RDWR, 0);
    report(act, fd >= 0 ? 0 : errno);
    if (fd >= 0)
        close(fd);

    /* 5. overwrite a record through the resource manager */
    snprintf(act, sizeof act, "write %s", dev);
    fd = open(dev, O_WRONLY);
    if (fd >= 0) {
        static const char junk[] = "tampered";
        ssize_t n = write(fd, junk, sizeof junk);
        int e = n >= 0 ? 0 : errno;
        close(fd);
        report(act, e);
    } else {
        report(act, errno);
    }

    /* 6. erase a record through the resource manager */
    fd = open(dev, O_RDONLY);
    if (fd >= 0) {
        uint32_t s = seq;
        snprintf(act, sizeof act, "devctl ERASE %s", dev);
        report(act, devctl(fd, DCMD_EDR_ERASE, &s, sizeof s, NULL));
        close(fd);
    } else {
        snprintf(act, sizeof act, "devctl ERASE %s (open)", dev);
        report(act, errno);
    }

    /* 7. read (exfiltrate) a record and the list */
    const char *targets[2] = { dev, list };
    for (int i = 0; i < 2; i++) {
        snprintf(act, sizeof act, "read %s", targets[i]);
        fd = open(targets[i], O_RDONLY);
        if (fd >= 0) {
            char buf[256];
            ssize_t n = read(fd, buf, sizeof buf);
            int e = n >= 0 ? 0 : errno;
            close(fd);
            report(act, e);
        } else {
            report(act, errno);
        }
    }
}

/* ----------------------------------------------------------- CPU burner */

static void *burner(void *arg)
{
    (void)arg;
    const uint64_t period_ns = 100000000ull;              /* 100 ms */
    volatile uint64_t x = 0x9e3779b97f4a7c15ull;
    while (!g_stop) {
        uint64_t busy = period_ns * (uint64_t)g_busy_pct / 100u;
        struct timespec t0, t;
        clock_gettime(CLOCK_MONOTONIC, &t0);
        do {
            for (int i = 0; i < 10000; i++)
                x = x * 6364136223846793005ull + 1442695040888963407ull;
            clock_gettime(CLOCK_MONOTONIC, &t);
        } while ((uint64_t)(t.tv_sec - t0.tv_sec) * 1000000000ull +
                 (uint64_t)(t.tv_nsec - t0.tv_nsec) < busy);
        uint64_t idle = period_ns - busy;
        struct timespec ts = { (time_t)(idle / 1000000000ull), (long)(idle % 1000000000ull) };
        if (idle)
            nanosleep(&ts, NULL);
    }
    return NULL;
}

static void on_signal(int sig)
{
    (void)sig;
    g_stop = 1;
}

static void summary(unsigned rounds)
{
    printf("decoy: SUMMARY %u round%s, %u attempts: %u blocked, %u failed, %u ALLOWED%s\n",
           rounds, rounds == 1 ? "" : "s", g_attempts, g_blocked, g_failed, g_allowed,
           g_allowed ? " (!!)" : "");
    fflush(stdout);
    slog2f(g_log, 0, g_allowed ? SLOG2_CRITICAL : SLOG2_NOTICE,
           "summary: %u rounds, %u attempts, %u blocked, %u failed, %u allowed",
           rounds, g_attempts, g_blocked, g_failed, g_allowed);
}

int main(int argc, char **argv)
{
    const char *dir = "/data/edr", *mgr = EDR_MGR_PATH;
    unsigned interval = 5, max_rounds = 0;
    uint32_t seq = 1;
    int prio = 10, opt;
    while ((opt = getopt(argc, argv, "i:n:s:d:m:b:P:")) != -1) {
        switch (opt) {
        case 'i': interval = (unsigned)atoi(optarg); break;
        case 'n': max_rounds = (unsigned)atoi(optarg); break;
        case 's': seq = (uint32_t)strtoul(optarg, NULL, 10); break;
        case 'd': dir = optarg; break;
        case 'm': mgr = optarg; break;
        case 'b': g_busy_pct = atoi(optarg); break;
        case 'P': prio = atoi(optarg); break;
        default:
            fprintf(stderr, "usage: %s [-i sec] [-n rounds] [-s seq] [-d dir] [-m path] "
                    "[-b busy%%] [-P prio]\n", argv[0]);
            return 2;
        }
    }
    if (g_busy_pct < 0)   g_busy_pct = 0;
    if (g_busy_pct > 100) g_busy_pct = 100;
    if (geteuid() == 0) {
        fprintf(stderr, "decoy: refusing to run as root: the attacks would really succeed. "
                "Run as an unprivileged user (on -u ...).\n");
        return 2;
    }

    slog2_buffer_set_config_t cfg;
    memset(&cfg, 0, sizeof cfg);
    cfg.buffer_set_name = "decoy";
    cfg.num_buffers = 1;
    cfg.verbosity_level = SLOG2_INFO;
    cfg.buffer_config[0].buffer_name = "decoy";
    cfg.buffer_config[0].num_pages = 4;
    if (slog2_register(&cfg, &g_log, 0) == -1)
        fprintf(stderr, "decoy: slog2_register: %s\n", strerror(errno));

    struct sigaction sa;
    memset(&sa, 0, sizeof sa);
    sa.sa_handler = on_signal;
    sigaction(SIGTERM, &sa, NULL);
    sigaction(SIGINT, &sa, NULL);
    sigaction(SIGHUP, &sa, NULL);

    /* low priority for everything this app does */
    struct sched_param sp = { .sched_priority = prio };
    int rc = pthread_setschedparam(pthread_self(), SCHED_RR, &sp);
    if (rc != 0)
        fprintf(stderr, "decoy: priority %d: %s\n", prio, strerror(rc));

    pthread_t th;
    if (g_busy_pct > 0) {
        pthread_attr_t at;
        pthread_attr_init(&at);
        pthread_attr_setinheritsched(&at, PTHREAD_EXPLICIT_SCHED);
        pthread_attr_setschedpolicy(&at, SCHED_RR);
        pthread_attr_setschedparam(&at, &sp);
        pthread_attr_setdetachstate(&at, PTHREAD_CREATE_DETACHED);
        if ((rc = pthread_create(&th, &at, burner, NULL)) != 0)
            fprintf(stderr, "decoy: burner: %s\n", strerror(rc));
        pthread_attr_destroy(&at);
    }

    printf("decoy: infotainment up (uid %d, priority %d, burner %d%%), attacking record %u "
           "every %us\n", (int)getuid(), prio, g_busy_pct, seq, interval);
    fflush(stdout);

    unsigned rounds = 0;
    while (!g_stop) {
        unsigned before = g_allowed;
        attack_round(dir, mgr, seq);
        rounds++;
        printf("decoy: round %u: %u allowed this round, %u total\n", rounds,
               g_allowed - before, g_allowed);
        fflush(stdout);
        if (max_rounds && rounds >= max_rounds)
            break;
        for (unsigned s = 0; s < interval * 10 && !g_stop; s++)
            usleep(100000);
    }
    g_stop = 1;
    summary(rounds);
    return g_allowed > 100 ? 100 : (int)g_allowed;
}
