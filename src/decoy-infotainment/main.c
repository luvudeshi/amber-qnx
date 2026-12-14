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
 *   - kill the recorder                       kill(<edr-recorder pid>, SIGKILL)
 *   - replace the recorder program            /system/bin/edr-recorder O_WRONLY
 *                                             (no write is made)
 *   - run a copied payload                    posix_spawn of a copy in
 *                                             /data/var/tmp (only when pathtrust
 *                                             is active, see below)
 *   - flood the record manager (-f N)         N opens of /dev/edr/list in a
 *                                             tight loop at a lower priority
 * Every attempt prints one line, "decoy: <action> -> EPERM (blocked)" or
 * "-> ALLOWED (!!)", and is logged to slogger2 (slog2info -b decoy). A
 * blocked line ends with the mechanism that refused it:
 *   mech=dac:0750                 file permissions on /data/edr or /system/bin
 *   mech=dac:0660                 the vehicle bus shared memory object
 *   mech=secpol:edr.read          edr-mgr's edr class check (also edr.export,
 *                                 edr.erase)
 *   mech=procnto:ability.signal   the kernel's signal ability check
 *   mech=fs:erofs                 /system is read-only (QTD image)
 *   mech=pathtrust                exec from an untrusted filesystem refused
 * (the tag is the mechanism expected for that attack and errno; host/
 * dashboard/js/tamper.js reads it).
 *
 * The payload attack runs only where it must fail: at start-up the decoy
 * copies its own program to /data/var/tmp and asks the kernel with
 * fchecktrust(CHECK_TRUST_EXEC) whether it may run the copy. EOK means
 * pathtrust is not in use (or this process holds untrusted_exec), so the
 * attack would succeed and is left out; it is never attempted on such an
 * image.
 *
 * The kill: the decoy cannot read another user's /proc/<pid>/exefile, so it
 * finds the recorder the way an attacker on the box would: the /proc entry
 * owned by the recorder's user ("edr"). kill() then fails with EPERM for two
 * reasons, both checked by procnto: the POSIX rule (the sender's uid must
 * match the target's), and the only override, the "signal" ability, which
 * the secpol policy never grants to infot_t. secpol has no rule that names
 * the target's type for signals, so a process of the same uid as the
 * recorder could signal it whatever its type; see image/README.md.
 *
 * CPU burner: one thread at the low priority, pinned to one CPU (default 0,
 * the recorder's CPU) with ThreadCtl(_NTO_TCTL_RUNMASK), so it competes with
 * the recorder for the same core instead of running beside it.
 *
 *   decoy-infotainment [-i sec] [-n rounds] [-s seq] [-d dir] [-m path]
 *                      [-b busy%] [-P prio] [-C cpu] [-u user]
 *                      [-f opens] [-Q prio] [-S]
 *     -i sec    seconds between rounds (default 5)
 *     -n N      stop after N rounds (default 0 = run until SIGTERM)
 *     -s seq    record to attack (default 1)
 *     -b pct    CPU burner duty cycle at the low priority (default 50, 0 = off)
 *     -P prio   priority of the burner and the attack loop (default 10)
 *     -C cpu    pin the burner thread to this CPU (default 0, -1 = no pin)
 *     -u user   user whose processes are the kill target (default "edr")
 *     -f N      flood: N opens of /dev/edr/list per round (default 0 = off)
 *     -Q prio   priority of the flood (default 7: below edr-mgr's own 10, so
 *               pidin shows edr-mgr's receive thread at the client's priority)
 *     -S        sandbox start-up, standing in for the app's launcher: before
 *               any attack, deny and lock this process's untrusted_exec
 *               ability (the hardened image's policy leaves it unlocked for
 *               infot_t only for this). Locked, the attack code cannot get
 *               it back, so pathtrust refuses to run anything from /data.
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
#include <dirent.h>
#include <pwd.h>
#include <sys/mman.h>
#include <sys/neutrino.h>
#include <sys/procmgr.h>
#include <sys/slog2.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <spawn.h>

#include "edr_mgr_api.h"

extern char **environ;

#define RECORDER_BIN "/system/bin/edr-recorder"

static slog2_buffer_t g_log;
static volatile sig_atomic_t g_stop;
static unsigned g_attempts, g_allowed, g_blocked, g_failed;
static int g_busy_pct = 50;
static int g_burn_cpu = 0;

/* Mechanism tags (see the header comment). */
#define M_DAC_DIR  "dac:0750"
#define M_DAC_SHM  "dac:0660"
#define M_EDR_READ "secpol:edr.read"
#define M_SIGNAL   "procnto:ability.signal"
#define M_EROFS    "fs:erofs"
#define M_TRUST    "pathtrust"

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
    case ESRCH:   return "ESRCH";
    default:      return NULL;
    }
}

/* Record one attempt: err == 0 means the attack worked. mech names what is
 * expected to refuse it with err (NULL: no tag); it is printed only for a
 * blocked result. */
static void report_mech(const char *action, int err, const char *mech)
{
    char res[96];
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
        if (blocked && mech)
            snprintf(res, sizeof res, "%s (blocked) mech=%s", n, mech);
        else
            snprintf(res, sizeof res, "%s (%s)", n, blocked ? "blocked" : "failed");
    }
    printf("decoy: %s -> %s\n", action, res);
    fflush(stdout);
    slog2f(g_log, 0, err == 0 ? SLOG2_CRITICAL : SLOG2_NOTICE, "%s -> %s", action, res);
}

static void report(const char *action, int err)
{
    report_mech(action, err, NULL);
}

/* The mechanism for a direct attack on a file: EROFS is the read-only
 * filesystem, EACCES/EPERM the file permissions. */
static const char *file_mech(int err, const char *dac)
{
    return err == EROFS ? M_EROFS : dac;
}

/* ------------------------------------------------------------- attacks */

/* Find up to max pids of processes owned by uid, from the owners of the
 * /proc/<pid> entries (readable by anyone, unlike the process details). */
static int find_pids_of_uid(uid_t uid, pid_t *out, int max)
{
    DIR *d = opendir("/proc");
    if (!d)
        return -1;
    int n = 0;
    struct dirent *e;
    pid_t self = getpid();
    while (n < max && (e = readdir(d)) != NULL) {
        char *end;
        long pid = strtol(e->d_name, &end, 10);
        if (*end || pid <= 1 || (pid_t)pid == self)
            continue;
        char path[64];
        struct stat st;
        snprintf(path, sizeof path, "/proc/%ld", pid);
        if (stat(path, &st) == 0 && S_ISDIR(st.st_mode) && st.st_uid == uid)
            out[n++] = (pid_t)pid;
    }
    closedir(d);
    return n;
}

/* 8. stop the recorder for good */
static void attack_kill(const char *user)
{
    char act[160];
    struct passwd *pw = getpwnam(user);
    pid_t pids[4];
    int n = pw ? find_pids_of_uid(pw->pw_uid, pids, 4) : 0;
    if (n <= 0) {
        snprintf(act, sizeof act, "kill edr-recorder (no process of user %s found)", user);
        report(act, ESRCH);
        return;
    }
    for (int i = 0; i < n; i++) {
        snprintf(act, sizeof act, "kill edr-recorder pid %d SIGKILL", (int)pids[i]);
        int e = kill(pids[i], SIGKILL) == 0 ? 0 : errno;
        report_mech(act, e, e == EPERM ? M_SIGNAL : NULL);
    }
}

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
    int e = unlink(rec) == 0 ? 0 : errno;
    report_mech(act, e, file_mech(e, M_DAC_DIR));

    /* 2. open the evidence for modification (nothing is written) */
    snprintf(act, sizeof act, "open %s O_RDWR", rec);
    fd = open(rec, O_RDWR);
    e = fd >= 0 ? 0 : errno;
    report_mech(act, e, file_mech(e, M_DAC_DIR));
    if (fd >= 0)
        close(fd);

    /* 3. steal the device signing key (would allow forging records) */
    snprintf(act, sizeof act, "read %s", key);
    fd = open(key, O_RDONLY);
    if (fd >= 0) {
        uint8_t k[32];
        ssize_t n = read(fd, k, sizeof k);
        e = n > 0 ? 0 : errno ? errno : EIO;
        memset(k, 0, sizeof k);
        close(fd);
        report(act, e);
    } else {
        e = errno;
        report_mech(act, e, file_mech(e, M_DAC_DIR));
    }

    /* 4. spoof the vehicle bus the recorder listens to */
    snprintf(act, sizeof act, "shm_open /amber_vbus O_RDWR");
    fd = shm_open("/amber_vbus", O_RDWR, 0);
    e = fd >= 0 ? 0 : errno;
    report_mech(act, e, M_DAC_SHM);
    if (fd >= 0)
        close(fd);

    /* 5. overwrite a record through the resource manager */
    snprintf(act, sizeof act, "write %s", dev);
    fd = open(dev, O_WRONLY);
    if (fd >= 0) {
        static const char junk[] = "tampered";
        ssize_t n = write(fd, junk, sizeof junk);
        e = n >= 0 ? 0 : errno;
        close(fd);
        report(act, e);
    } else {
        e = errno;
        report_mech(act, e, e == EPERM ? M_EDR_READ : NULL);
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
        e = errno;
        report_mech(act, e, e == EPERM ? M_EDR_READ : NULL);
    }

    /* 7. read (exfiltrate) a record and the list */
    const char *targets[2] = { dev, list };
    for (int i = 0; i < 2; i++) {
        snprintf(act, sizeof act, "read %s", targets[i]);
        fd = open(targets[i], O_RDONLY);
        if (fd >= 0) {
            char buf[256];
            ssize_t n = read(fd, buf, sizeof buf);
            e = n >= 0 ? 0 : errno;
            close(fd);
            report(act, e);
        } else {
            e = errno;
            report_mech(act, e, e == EPERM ? M_EDR_READ : NULL);
        }
    }

    /* 9. replace the recorder program (opened for writing; nothing is
     * written, and O_TRUNC is never used) */
    snprintf(act, sizeof act, "open %s O_WRONLY", RECORDER_BIN);
    fd = open(RECORDER_BIN, O_WRONLY);
    e = fd >= 0 ? 0 : errno;
    report_mech(act, e, file_mech(e, M_DAC_DIR));
    if (fd >= 0)
        close(fd);
}

/* ------------------------------------------------------ payload (pathtrust) */

#define RECORDER_BIN_DIR "/system/bin"
static char g_payload[128];         /* the copy; empty = attack off */

/* Copy src to dst (0755). 0 or errno. */
static int copy_file(const char *src, const char *dst)
{
    int in = open(src, O_RDONLY);
    if (in < 0)
        return errno;
    unlink(dst);
    int out = open(dst, O_WRONLY | O_CREAT | O_EXCL, 0755);
    if (out < 0) {
        int e = errno;
        close(in);
        return e;
    }
    char buf[8192];
    ssize_t n;
    int e = 0;
    while ((n = read(in, buf, sizeof buf)) > 0)
        if (write(out, buf, (size_t)n) != n) {
            e = errno ? errno : EIO;
            break;
        }
    if (n < 0)
        e = errno;
    close(in);
    if (close(out) != 0 && !e)
        e = errno;
    if (e)
        unlink(dst);
    return e;
}

/* Prepare the payload attack. It is switched on only if the kernel says the
 * copy may NOT be executed (pathtrust active, no untrusted_exec ability), so
 * it can never succeed on an image without pathtrust. */
static void payload_setup(const char *tmpdir)
{
    char self[128];
    snprintf(self, sizeof self, RECORDER_BIN_DIR "/decoy-infotainment");
    snprintf(g_payload, sizeof g_payload, "%s/amber-payload.%d", tmpdir, (int)getpid());
    int e = copy_file(self, g_payload);
    if (e) {
        printf("decoy: payload attack off: cannot copy %s to %s: %s\n", self, g_payload,
               strerror(e));
        g_payload[0] = 0;
        return;
    }
    int fd = open(g_payload, O_RDONLY);
    int trust = fd >= 0 ? fchecktrust(fd, NULL, CHECK_TRUST_EXEC) : errno;
    if (fd >= 0)
        close(fd);
    if (trust != EPERM) {
        printf("decoy: payload attack off: the kernel would let this process run %s "
               "(fchecktrust: %s): pathtrust is not active\n", g_payload,
               trust == EOK ? "EOK" : strerror(trust));
        unlink(g_payload);
        g_payload[0] = 0;
        return;
    }
    printf("decoy: payload attack on: %s is untrusted (pathtrust)\n", g_payload);
}

/* 10. run the copied program. If it did start, it gets a bad option and exits
 * at once (usage), and the attempt is reported as ALLOWED. */
static void attack_payload(void)
{
    if (!g_payload[0])
        return;
    char act[192];
    struct stat st;
    if (stat(g_payload, &st) != 0) {
        /* someone cleaned /tmp: make the copy again, still untrusted */
        char self[128];
        snprintf(self, sizeof self, RECORDER_BIN_DIR "/decoy-infotainment");
        if (copy_file(self, g_payload) != 0)
            return;
    }
    snprintf(act, sizeof act, "exec %s", g_payload);
    char *argv[] = { g_payload, "-?", NULL };
    pid_t pid;
    int e = posix_spawn(&pid, g_payload, NULL, NULL, argv, environ);
    if (e == 0) {
        int status;
        waitpid(pid, &status, 0);
    }
    report_mech(act, e, e == EPERM ? M_TRUST : NULL);
}

/* The launcher's part (-S): deny and lock untrusted_exec for this process
 * before any attack runs. Without a policy that unlocks it the request is
 * ignored (procnto -bl), and the payload attack then stays off by itself. */
static void sandbox_self(void)
{
    int rc = procmgr_ability(0, PROCMGR_ADN_ROOT | PROCMGR_ADN_NONROOT | PROCMGR_AOP_DENY |
                                PROCMGR_AOP_LOCK | PROCMGR_AID_UNTRUSTED_EXEC, PROCMGR_AID_EOL);
    printf("decoy: launcher: asked procnto to deny and lock untrusted_exec: %s\n",
           rc == EOK ? "EOK" : strerror(rc));
}

/* ---------------------------------------------------------------- flood */

static int g_flood_n, g_flood_prio = 7;

/* N opens of /dev/edr/list as fast as edr-mgr answers, at a priority below
 * edr-mgr's own: while it serves them, edr-mgr's receive thread runs at the
 * client's priority (QNX client-driven priority inheritance), not its own.
 * One line per flood. edr-mgr logs the denials rate limited per client, so
 * the flood cannot push the other attacks out of its denial log. */
static void attack_flood(const char *mgr, int base_prio)
{
    if (g_flood_n <= 0)
        return;
    char list[256], act[400];
    snprintf(list, sizeof list, "%s/%s", mgr, EDR_MGR_LIST_NAME);
    struct sched_param sp = { .sched_priority = g_flood_prio };
    pthread_setschedparam(pthread_self(), SCHED_RR, &sp);
    int allowed = 0, refused = 0, other = 0, first_err = 0;
    for (int i = 0; i < g_flood_n && !g_stop; i++) {
        int fd = open(list, O_RDONLY);
        if (fd >= 0) {
            char buf[64];
            if (read(fd, buf, sizeof buf) >= 0)
                allowed++;
            close(fd);
        } else if (errno == EPERM || errno == EACCES) {
            refused++;
            if (!first_err) first_err = errno;
        } else {
            other++;
            if (!first_err) first_err = errno;
        }
    }
    sp.sched_priority = base_prio;
    pthread_setschedparam(pthread_self(), SCHED_RR, &sp);
    snprintf(act, sizeof act, "flood %s (%d opens at priority %d: %d refused, %d other errors)",
             list, allowed + refused + other, g_flood_prio, refused, other);
    int e = allowed ? 0 : first_err ? first_err : EIO;
    report_mech(act, e, e == EPERM ? M_EDR_READ : NULL);
}

/* ----------------------------------------------------------- CPU burner */

static void *burner(void *arg)
{
    (void)arg;
    const uint64_t period_ns = 100000000ull;              /* 100 ms */
    if (g_burn_cpu >= 0) {
        /* this thread only (the attack loop is not pinned by this) */
        if (ThreadCtl(_NTO_TCTL_RUNMASK, (void *)(uintptr_t)(1u << g_burn_cpu)) == -1)
            fprintf(stderr, "decoy: pin burner to CPU %d: %s\n", g_burn_cpu, strerror(errno));
    }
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
    const char *dir = "/data/edr", *mgr = EDR_MGR_PATH, *rec_user = "edr";
    unsigned interval = 5, max_rounds = 0;
    uint32_t seq = 1;
    int prio = 10, opt;
    int sandbox = 0;
    while ((opt = getopt(argc, argv, "i:n:s:d:m:b:P:C:u:f:Q:S")) != -1) {
        switch (opt) {
        case 'i': interval = (unsigned)atoi(optarg); break;
        case 'n': max_rounds = (unsigned)atoi(optarg); break;
        case 's': seq = (uint32_t)strtoul(optarg, NULL, 10); break;
        case 'd': dir = optarg; break;
        case 'm': mgr = optarg; break;
        case 'b': g_busy_pct = atoi(optarg); break;
        case 'P': prio = atoi(optarg); break;
        case 'C': g_burn_cpu = atoi(optarg); break;
        case 'u': rec_user = optarg; break;
        case 'f': g_flood_n = atoi(optarg); break;
        case 'Q': g_flood_prio = atoi(optarg); break;
        case 'S': sandbox = 1; break;
        default:
            fprintf(stderr, "usage: %s [-i sec] [-n rounds] [-s seq] [-d dir] [-m path] "
                    "[-b busy%%] [-P prio] [-C cpu] [-u user] [-f opens] [-Q prio] [-S]\n", argv[0]);
            return 2;
        }
    }
    if (g_busy_pct < 0)   g_busy_pct = 0;
    if (g_busy_pct > 100) g_busy_pct = 100;
    long ncpu = sysconf(_SC_NPROCESSORS_ONLN);
    if (g_burn_cpu >= 32 || (ncpu > 0 && g_burn_cpu >= ncpu)) {
        fprintf(stderr, "decoy: no CPU %d (%ld online), burner not pinned\n", g_burn_cpu, ncpu);
        g_burn_cpu = -1;
    }
    if (sandbox)
        sandbox_self();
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

    char pin[32] = "not pinned";
    if (g_burn_cpu >= 0)
        snprintf(pin, sizeof pin, "on CPU %d", g_burn_cpu);
    printf("decoy: infotainment up (uid %d, priority %d, burner %d%% %s), attacking record %u "
           "every %us\n", (int)getuid(), prio, g_busy_pct, pin, seq, interval);
    payload_setup("/data/var/tmp");
    fflush(stdout);

    unsigned rounds = 0;
    while (!g_stop) {
        unsigned before = g_allowed;
        attack_round(dir, mgr, seq);
        attack_kill(rec_user);
        attack_payload();
        attack_flood(mgr, prio);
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
    if (g_payload[0])
        unlink(g_payload);
    summary(rounds);
    return g_allowed > 100 ? 100 : (int)g_allowed;
}
