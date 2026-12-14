/*
 * Amber - edr-mgr: the /dev/edr resource manager (QNX only).
 *
 * The evidence store /data/edr is private to the recorder's user. edr-mgr is
 * the one sanctioned way to look at it: a read-only resource manager that
 * checks every open, read and devctl against the custom secpol permission
 * class "edr" { read export erase } and logs every denial (with the client's
 * pid and secpol type) to slogger2. See src/common/edr_mgr_api.h for the
 * client interface.
 *
 *   edr-mgr [-d dir] [-k pubkey] [-m path] [-U uid[:gid]] [-r gid] [-M gid] [-E] [-v]
 *     -d dir      record directory (default /data/edr)
 *     -k file     pinned recorder public key (default <dir>/pubkey)
 *     -m path     mount point (default /dev/edr)
 *     -U uid:gid  switch to this user after attaching (when started as root)
 *     -r gid      reader group: /dev/edr is 0550 and its files 0440, owner root,
 *                 group gid (POSIX permissions as a second gate: a type left
 *                 unrestricted by secpolgenerate still needs the group)
 *     -M gid      maintenance group: DCMD_EDR_ERASE also needs euid 0 or this
 *                 group (in addition to edr:erase)
 *     -E          maintenance mode: DCMD_EDR_ERASE may replace UNLOCKED events
 *                 with tombstones (needs write access to the record directory)
 *     -v          also print denials on stderr
 *
 *   /dev/edr/<seq> is the most complete file of the event: event_<seq>_full.edr,
 *   or event_<seq>_pre.edr if the pulse was never committed.
 *
 * Launch (secpol image):  on -T edrmgr_t -u <edr uid>:<edr gid> edr-mgr
 *   (edrmgr_t needs: ability nonroot pathspace public_channel; allow_attach
 *    edrmgr_t /dev/edr; clients: <t> edrmgr_t:channel connect + edr perms)
 * Launch (no policy):     edr-mgr -U <edr uid>:<edr gid>   (as root)
 *   With no policy, libsecpol falls back to environment variables of THIS
 *   process: SECPOL_edr_<perm>_GID, SECPOL_edr_GID, SECPOL_GID (client must
 *   be in that group), and otherwise only root clients are allowed.
 *
 * Privilege drop after attaching: -U (setuid), then
 * secpol_transition_type(NULL, NULL, 0) (derive_type edrmgr_t run ...). Then
 * it asks procnto to deny and lock the dangerous procmgr abilities (pathspace,
 * spawn, setuid, ...); that only takes effect when no policy has locked them.
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include <errno.h>
#include <fcntl.h>
#include <grp.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#include <dirent.h>
#include <devctl.h>
#include <sys/stat.h>
#include <sys/procmgr.h>

struct edr_ocb;
#define IOFUNC_OCB_T struct edr_ocb
#include <sys/iofunc.h>
#include <sys/dispatch.h>
#include <sys/resmgr.h>
#include <sys/slog2.h>
#include <secpol/secpol.h>

#include "edr_mgr_api.h"
#include "edr_store.h"

enum { NODE_DIR, NODE_LIST, NODE_REC };
enum { P_READ, P_EXPORT, P_ERASE, P_COUNT };
static const char *const perm_names[P_COUNT] = { EDR_PERM_READ, EDR_PERM_EXPORT, EDR_PERM_ERASE };

#define MAX_EXPORT_BYTES (256u * 1024u)    /* a record file is EDR_RECORD_SIZE bytes */

struct edr_ocb {
    iofunc_ocb_t hdr;         /* MUST be first */
    int          kind;
    uint32_t     seq;         /* NODE_REC */
    uint8_t     *data;        /* snapshot taken at open: list text / record bytes */
    size_t       len;
    uint32_t    *seqs;        /* NODE_DIR snapshot */
    int          nseqs;
};

static const char *g_dir = "/data/edr";
static const char *g_keyfile;
static uint8_t g_pub[32];
static int g_have_pub, g_allow_erase, g_verbose;
static long g_read_gid = -1, g_maint_gid = -1;

static slog2_buffer_t g_log;              /* start-up, errors, erases     */
static slog2_buffer_t g_dlog;             /* denials (rate limited)       */
static secpol_permission_t *g_perm[P_COUNT];
static uint32_t g_otype;                   /* our type at start-up = object type */

static iofunc_attr_t g_dir_attr, g_list_attr;
static iofunc_attr_t *g_rec_attr[EDR_MAX_RECORDS + 1];
static iofunc_mount_t g_mount;
static iofunc_funcs_t g_ocb_funcs;

/* ------------------------------------------------------------------ util */

#define LOG(sev, ...) do { \
        slog2f(g_log, 0, (sev), __VA_ARGS__); \
        if (g_verbose || (sev) <= SLOG2_ERROR) { fprintf(stderr, "edr-mgr: " __VA_ARGS__); fputc('\n', stderr); } \
    } while (0)

static void load_pubkey(void)
{
    if (g_have_pub)
        return;
    char def[512];
    snprintf(def, sizeof def, "%s/pubkey", g_dir);
    g_have_pub = edr_pubkey_load(g_keyfile ? g_keyfile : def, g_pub) == 0;
}

static const char *type_name(uint32_t id)
{
    const char *n = secpol_get_type_name(NULL, id);
    return n ? n : "-";
}

static const char *node_name(int kind, uint32_t seq, char *buf, size_t n)
{
    if (kind == NODE_DIR)       snprintf(buf, n, "/");
    else if (kind == NODE_LIST) snprintf(buf, n, EDR_MGR_LIST_NAME);
    else                        snprintf(buf, n, "%u", seq);
    return buf;
}

/*
 * Denials are rate limited per (client pid, request, reason): the first
 * DENY_LOG_FIRST are logged, then one summary line at 10, 100, 1000, ...
 * repeats. A client that hammers /dev/edr (the decoy does, every few
 * seconds) can therefore not rotate other clients' denials out of the
 * slog2 buffer. Denials also go to their own buffer ("denials"), so the
 * start-up line and erase records in "edr_mgr" are never pushed out by them.
 */
#define DENY_SLOTS     64
#define DENY_LOG_FIRST 3
struct deny_slot { pid_t pid; uint32_t key; unsigned count; time_t first, last; };
static struct deny_slot g_deny[DENY_SLOTS];

static uint32_t hash_str(uint32_t h, const char *p)
{
    for (; *p; p++)
        h = (h ^ (uint8_t)*p) * 16777619u;
    return h;
}

/* Returns the repeat count for this denial (1 = first). */
static unsigned deny_count(pid_t pid, const char *what, const char *why, time_t *first)
{
    uint32_t key = hash_str(hash_str(2166136261u, what), why);
    time_t now = time(NULL);
    struct deny_slot *victim = &g_deny[0];
    for (int i = 0; i < DENY_SLOTS; i++) {
        struct deny_slot *d = &g_deny[i];
        if (d->count && d->pid == pid && d->key == key) {
            d->count++;
            d->last = now;
            *first = d->first;
            return d->count;
        }
        if (!d->count || d->last < victim->last)
            victim = d;                 /* empty, or least recently used */
        if (!d->count)
            break;
    }
    *victim = (struct deny_slot){ pid, key, 1, now, now };
    *first = now;
    return 1;
}

static int should_log(unsigned n)
{
    if (n <= DENY_LOG_FIRST)
        return 1;
    while (n % 10 == 0)
        n /= 10;
    return n == 1;                      /* 10, 100, 1000, ... */
}

/* Log a refused request with who asked (pid, euid, secpol type). */
static void log_refusal(resmgr_context_t *ctp, const char *what, const char *why)
{
    time_t first;
    unsigned n = deny_count(ctp->info.pid, what, why, &first);
    if (!should_log(n))
        return;
    int euid = -1;
    struct _client_info *ci = NULL;
    if (iofunc_client_info_ext(ctp, 0, &ci, 0) == EOK && ci) {
        euid = (int)ci->cred.euid;
        iofunc_client_info_ext_free(&ci);
    }
    char rep[80] = "";
    if (n > 1)
        snprintf(rep, sizeof rep, " [repeat %u in %lds%s]", n, (long)(time(NULL) - first),
                 n == DENY_LOG_FIRST ? "; now logging at 10, 100, 1000... repeats" : "");
    slog2f(g_dlog, 0, SLOG2_WARNING, "DENIED %s: %s (pid %d euid %d type %u/%s)%s", what, why,
           (int)ctp->info.pid, euid, (unsigned)ctp->info.type_id,
           type_name(ctp->info.type_id), rep);
    if (g_verbose)
        fprintf(stderr, "edr-mgr: DENIED %s: %s (pid %d euid %d type %s)%s\n", what, why,
                (int)ctp->info.pid, euid, type_name(ctp->info.type_id), rep);
}

/* POSIX gate for erase: euid 0, or the maintenance group (-M). */
static int in_maint_group(resmgr_context_t *ctp)
{
    if (g_maint_gid < 0)
        return 1;
    struct _client_info *ci = NULL;
    int ok = 0;
    if (iofunc_client_info_ext(ctp, 0, &ci, IOFUNC_CLIENTINFO_GETGROUPS) == EOK && ci) {
        ok = ci->cred.euid == 0 || ci->cred.egid == (gid_t)g_maint_gid;
        for (unsigned i = 0; !ok && i < ci->cred.ngroups; i++)
            ok = ci->cred.grouplist[i] == (gid_t)g_maint_gid;
        iofunc_client_info_ext_free(&ci);
    }
    return ok;
}

/* The secpol check. Fails closed if the permission could not be looked up. */
static int check_perm(resmgr_context_t *ctp, int p, const char *what)
{
    if (g_perm[p] && secpol_check_permission(&ctp->info, g_otype, g_perm[p]) == 0)
        return EOK;
    char why[64];
    snprintf(why, sizeof why, "no %s:%s", EDR_SECPOL_CLASS, perm_names[p]);
    log_refusal(ctp, what, why);
    return EPERM;
}

static int read_file(const char *path, uint8_t **out, size_t *outlen, struct stat *stp)
{
    int fd = open(path, O_RDONLY);
    if (fd < 0)
        return errno;
    struct stat st;
    if (fstat(fd, &st) != 0 || !S_ISREG(st.st_mode) || st.st_size < 0 ||
        (uint64_t)st.st_size > MAX_EXPORT_BYTES) {
        close(fd);
        return EIO;
    }
    size_t len = (size_t)st.st_size;
    uint8_t *buf = malloc(len ? len : 1);
    if (!buf) {
        close(fd);
        return ENOMEM;
    }
    size_t got = 0;
    while (got < len) {
        ssize_t n = read(fd, buf + got, len - got);
        if (n < 0 && errno == EINTR)
            continue;
        if (n <= 0)
            break;
        got += (size_t)n;
    }
    close(fd);
    *out = buf;
    *outlen = got;
    if (stp)
        *stp = st;
    return EOK;
}

/* --------------------------------------------------------------- listing */

struct list_ctx { char *buf; size_t len, cap; int n; uint32_t last; };

static void list_cb(void *ctx, uint32_t seq, const char *path, const edr_record_t *r,
                    edr_status_t st)
{
    struct list_ctx *c = ctx;
    if (c->cap - c->len < 96) {
        size_t ncap = c->cap * 2;
        char *nb = realloc(c->buf, ncap);
        if (!nb)
            return;
        c->buf = nb;
        c->cap = ncap;
    }
    const char *phase = strstr(path, "_full.edr") ? "full" : "pre";
    int w = snprintf(c->buf + c->len, c->cap - c->len, "%u %s %s %.1f %s\n", seq, phase,
                     r && (r->flags & EDR_FLAG_LOCKED) ? "yes" : "no",
                     r ? r->max_dv_kmh : 0.0f, st == EDR_OK ? "OK" :
                     st == EDR_ERASED ? "ERASED" : edr_status_str(st));
    if (w > 0 && (size_t)w < c->cap - c->len)
        c->len += (size_t)w;
    if (c->n == 0 || c->last != seq)
        c->n++;                         /* events, not files */
    c->last = seq;
}

/* Verify every record (signature, pinned key, hash chain, gaps) and render
 * the text listing. */
static int build_list(uint8_t **out, size_t *outlen, int *nrec, int *nfail, uint32_t *last)
{
    load_pubkey();
    struct list_ctx c = { .cap = 4096 };
    c.buf = malloc(c.cap);
    if (!c.buf)
        return ENOMEM;
    c.len = (size_t)snprintf(c.buf, c.cap, "# seq phase locked max_dv_kmh status\n");
    char why[96] = "";
    int fails;
    DIR *d = opendir(g_dir);
    if (!d) {
        int e = errno;
        snprintf(why, sizeof why, ", store unreadable: %s", strerror(e));
        LOG(SLOG2_ERROR, "cannot read the record directory %s: %s", g_dir, strerror(e));
        fails = 1;
    } else {
        closedir(d);
        fails = edr_store_verify_all(g_dir, g_have_pub ? g_pub : NULL, list_cb, &c);
    }
    char tail[192];
    int w = snprintf(tail, sizeof tail, "# %d event%s, %d failure%s%s%s\n", c.n,
                     c.n == 1 ? "" : "s", fails, fails == 1 ? "" : "s",
                     g_have_pub ? "" : ", key NOT pinned", why);
    if (w > 0 && c.cap - c.len > (size_t)w) {
        memcpy(c.buf + c.len, tail, (size_t)w);
        c.len += (size_t)w;
    }
    if (nrec)  *nrec = c.n;
    if (nfail) *nfail = fails;
    if (last)  *last = c.last;
    *out = (uint8_t *)c.buf;
    *outlen = c.len;
    return EOK;
}

/* ------------------------------------------------------------ OCB / attr */

static struct edr_ocb *ocb_calloc(resmgr_context_t *ctp, iofunc_attr_t *attr)
{
    (void)ctp;
    (void)attr;
    return calloc(1, sizeof(struct edr_ocb));
}

static void ocb_free(struct edr_ocb *o)
{
    free(o->data);
    free(o->seqs);
    free(o);
}

static void attr_setup(iofunc_attr_t *a, mode_t mode, ino_t ino)
{
    /* with a reader group: dir 0550, files 0440, root:<group> */
    if (g_read_gid >= 0)
        mode &= S_ISDIR(mode) ? ~(mode_t)0027 : ~(mode_t)0037;
    iofunc_attr_init(a, mode, NULL, NULL);
    a->mount = &g_mount;
    a->inode = ino;
    a->uid = 0;
    a->gid = g_read_gid >= 0 ? (gid_t)g_read_gid : 0;
}

/* The file an export of event <seq> serves: full if it exists, else pre. */
static void event_path(uint32_t seq, char *path, size_t n)
{
    edr_store_path(g_dir, seq, EDR_PHASE_FULL, path, n);
    if (access(path, F_OK) != 0)
        edr_store_path(g_dir, seq, EDR_PHASE_PRE, path, n);
}

static iofunc_attr_t *rec_attr(uint32_t seq)
{
    if (!g_rec_attr[seq]) {
        iofunc_attr_t *a = calloc(1, sizeof *a);
        if (!a)
            return NULL;
        attr_setup(a, S_IFREG | 0444, 16 + (ino_t)seq);
        g_rec_attr[seq] = a;
    }
    return g_rec_attr[seq];
}

/* ------------------------------------------------------- connect handlers */

static int parse_seq(const char *p, uint32_t *seq)
{
    if (!*p || *p == '0')               /* canonical form only: "1", not "01" */
        return -1;
    unsigned long v = 0;
    for (; *p; p++) {
        if (*p < '0' || *p > '9')
            return -1;
        v = v * 10 + (unsigned long)(*p - '0');
        if (v > EDR_MAX_RECORDS)
            return -1;
    }
    if (v < 1)
        return -1;
    *seq = (uint32_t)v;
    return 0;
}

static int edr_open(resmgr_context_t *ctp, io_open_t *msg, iofunc_attr_t *handle, void *extra)
{
    (void)extra;
    const char *p = msg->connect.path;
    int kind;
    uint32_t seq = 0;
    iofunc_attr_t *a;
    char what[64], nm[16];

    if (!p[0]) {
        kind = NODE_DIR;
        a = handle;
    } else if (strcmp(p, EDR_MGR_LIST_NAME) == 0) {
        kind = NODE_LIST;
        a = &g_list_attr;
    } else if (parse_seq(p, &seq) == 0) {
        kind = NODE_REC;
        a = NULL;
    } else {
        return ENOENT;
    }
    snprintf(what, sizeof what, "open %s", node_name(kind, seq, nm, sizeof nm));

    int st = check_perm(ctp, P_READ, what);
    if (st != EOK)
        return st;

    if (kind != NODE_DIR && (msg->connect.eflag & _IO_CONNECT_EFLAG_DIR))
        return ENOTDIR;                 /* "/dev/edr/1/" */

    /* evidence is read-only for everybody */
    if ((msg->connect.ioflag & _IO_FLAG_WR) || (msg->connect.ioflag & (O_TRUNC | O_CREAT))) {
        log_refusal(ctp, what, "write access (read-only)");
        return EROFS;
    }

    uint8_t *data = NULL;
    size_t len = 0;
    if (kind == NODE_REC) {
        char path[512];
        struct stat fst;
        memset(&fst, 0, sizeof fst);
        event_path(seq, path, sizeof path);
        st = read_file(path, &data, &len, &fst);
        if (st != EOK)
            return st == ENOENT ? ENOENT : st;
        if (!(a = rec_attr(seq))) {
            free(data);
            return ENOMEM;
        }
        a->nbytes = (off_t)len;
        /* stat() shows when the evidence was committed, not when we looked */
        a->mtime = a->ctime = a->atime = fst.st_mtime;
        a->flags &= ~(IOFUNC_ATTR_MTIME | IOFUNC_ATTR_CTIME | IOFUNC_ATTR_ATIME);
    } else if (kind == NODE_LIST) {
        st = build_list(&data, &len, NULL, NULL, NULL);
        if (st != EOK)
            return st;
        a->nbytes = (off_t)len;
    }

    st = iofunc_open(ctp, msg, a, NULL, NULL);       /* dattr must be NULL */
    if (st != EOK) {
        free(data);
        return st;
    }
    struct edr_ocb *o = ocb_calloc(ctp, a);
    if (!o) {
        free(data);
        return ENOMEM;
    }
    o->kind = kind;
    o->seq = seq;
    o->data = data;
    o->len = len;
    if (kind == NODE_DIR) {
        o->seqs = malloc(EDR_MAX_RECORDS * sizeof *o->seqs);
        int n = o->seqs ? edr_store_scan(g_dir, o->seqs, EDR_MAX_RECORDS) : 0;
        o->nseqs = n > 0 ? n : 0;
        a->nbytes = (off_t)o->nseqs + 1;
    }
    st = iofunc_ocb_attach(ctp, msg, &o->hdr, a, NULL);
    if (st != EOK) {
        ocb_free(o);
        return st;
    }
    return EOK;
}

static void refuse_connect(resmgr_context_t *ctp, const char *op, const char *path)
{
    char what[80];
    snprintf(what, sizeof what, "%s %s", op, path);
    log_refusal(ctp, what, "read-only");
}

static int edr_unlink(resmgr_context_t *ctp, io_unlink_t *msg, iofunc_attr_t *h, void *r)
{
    (void)h; (void)r;
    refuse_connect(ctp, "unlink", msg->connect.path);
    return EROFS;
}

static int edr_rename(resmgr_context_t *ctp, io_rename_t *msg, iofunc_attr_t *h, io_rename_extra_t *x)
{
    (void)h; (void)x;
    refuse_connect(ctp, "rename", msg->connect.path);
    return EROFS;
}

static int edr_mknod(resmgr_context_t *ctp, io_mknod_t *msg, iofunc_attr_t *h, void *r)
{
    (void)h; (void)r;
    refuse_connect(ctp, "mknod", msg->connect.path);
    return EROFS;
}

static int edr_link(resmgr_context_t *ctp, io_link_t *msg, iofunc_attr_t *h, io_link_extra_t *x)
{
    (void)h; (void)x;
    refuse_connect(ctp, "link", msg->connect.path);
    return EROFS;
}

/* ------------------------------------------------------------ I/O handlers */

#define ALIGN8(x) (((x) + 7u) & ~(size_t)7u)

static int read_dir(resmgr_context_t *ctp, io_read_t *msg, struct edr_ocb *o)
{
    char buf[2048] __attribute__((aligned(8)));
    size_t max = _IO_READ_GET_NBYTES(msg);
    if (max > sizeof buf)
        max = sizeof buf;
    size_t used = 0;
    off_t total = (off_t)o->nseqs + 1;      /* "list" + records */
    if (o->hdr.offset < 0)
        return EINVAL;
    while (o->hdr.offset < total) {
        char name[16];
        off_t i = o->hdr.offset;
        ino_t ino;
        if (i == 0) {
            snprintf(name, sizeof name, EDR_MGR_LIST_NAME);
            ino = g_list_attr.inode;
        } else {
            snprintf(name, sizeof name, "%u", o->seqs[i - 1]);
            ino = 16 + (ino_t)o->seqs[i - 1];
        }
        size_t nlen = strlen(name);
        size_t len = ALIGN8(offsetof(struct dirent, d_name) + nlen + 1);
        if (used + len > max)
            break;
        struct dirent *d = (struct dirent *)(void *)(buf + used);
        memset(d, 0, len);
        d->d_ino = ino;
        d->d_offset = i + 1;
        d->d_reclen = (int16_t)len;
        d->d_namelen = (int16_t)nlen;
        memcpy(d->d_name, name, nlen + 1);
        used += len;
        o->hdr.offset++;
    }
    if (used == 0 && o->hdr.offset < total && max > 0)
        return EMSGSIZE;
    MsgReply(ctp->rcvid, (long)used, buf, used);
    return _RESMGR_NOREPLY;
}

static int edr_read(resmgr_context_t *ctp, io_read_t *msg, struct edr_ocb *o)
{
    int st = iofunc_read_verify(ctp, msg, &o->hdr, NULL);
    if (st != EOK)
        return st;

    char what[64], nm[16];
    snprintf(what, sizeof what, "read %s", node_name(o->kind, o->seq, nm, sizeof nm));
    st = check_perm(ctp, o->kind == NODE_REC ? P_EXPORT : P_READ, what);
    if (st != EOK)
        return st;

    if (o->kind == NODE_DIR)
        return read_dir(ctp, msg, o);

    int xtype = msg->i.xtype & _IO_XTYPE_MASK;
    off_t off;
    if (xtype == _IO_XTYPE_OFFSET) {                     /* pread() */
        struct _xtype_offset *xo = _IO_INPUT_PAYLOAD(msg);
        if (ctp->size < sizeof(msg->i) + sizeof(*xo))
            return EBADMSG;
        off = xo->offset;
    } else if (xtype == _IO_XTYPE_NONE) {
        off = o->hdr.offset;
    } else {
        return ENOSYS;
    }
    if (off < 0)
        return EINVAL;

    size_t n = 0;
    if ((uint64_t)off < o->len) {
        n = o->len - (size_t)off;
        uint64_t want = _IO_READ_GET_NBYTES(msg);
        if (n > want)
            n = (size_t)want;
    }
    if (xtype == _IO_XTYPE_NONE)
        o->hdr.offset = off + (off_t)n;
    _IO_SET_READ_NBYTES(ctp, n);
    if (n == 0)
        return _RESMGR_NPARTS(0);
    return _RESMGR_PTR(ctp, (void *)(o->data + off), n);
}

static int ro_io(resmgr_context_t *ctp, struct edr_ocb *o, const char *op)
{
    char what[64], nm[16];
    snprintf(what, sizeof what, "%s %s", op, node_name(o->kind, o->seq, nm, sizeof nm));
    log_refusal(ctp, what, "read-only");
    return EROFS;
}

static int edr_write(resmgr_context_t *c, io_write_t *m, struct edr_ocb *o)   { (void)m; return ro_io(c, o, "write"); }
static int edr_chmod(resmgr_context_t *c, io_chmod_t *m, struct edr_ocb *o)   { (void)m; return ro_io(c, o, "chmod"); }
static int edr_chown(resmgr_context_t *c, io_chown_t *m, struct edr_ocb *o)   { (void)m; return ro_io(c, o, "chown"); }
static int edr_utime(resmgr_context_t *c, io_utime_t *m, struct edr_ocb *o)   { (void)m; return ro_io(c, o, "utime"); }
static int edr_space(resmgr_context_t *c, io_space_t *m, struct edr_ocb *o)   { (void)m; return ro_io(c, o, "truncate"); }
static int edr_acl(resmgr_context_t *c, io_acl_t *m, struct edr_ocb *o)       { (void)m; return ro_io(c, o, "acl"); }
static int edr_mmap(resmgr_context_t *c, io_mmap_t *m, struct edr_ocb *o)     { (void)c; (void)m; (void)o; return ENOSYS; }
static int edr_openfd(resmgr_context_t *c, io_openfd_t *m, struct edr_ocb *o) { (void)c; (void)m; (void)o; return ENOSYS; }

/* Erase: edr:erase, the maintenance group, then never a locked or
 * unverifiable event; with -E an unlocked event becomes tombstones. */
static int do_erase(resmgr_context_t *ctp, struct edr_ocb *o, uint32_t seq)
{
    char what[48];
    if (seq == 0 && o->kind == NODE_REC)
        seq = o->seq;
    snprintf(what, sizeof what, "erase %u", seq);
    int st = check_perm(ctp, P_ERASE, what);
    if (st != EOK)
        return st;
    if (!in_maint_group(ctp)) {
        log_refusal(ctp, what, "not root or in the maintenance group");
        return EPERM;
    }
    if (seq < 1 || seq > EDR_MAX_RECORDS)
        return EINVAL;

    static edr_record_t r;
    char path[512];
    int present = 0, erased = 0;
    load_pubkey();
    for (int phase = EDR_PHASE_PRE; phase <= EDR_PHASE_FULL; phase++) {
        edr_store_path(g_dir, seq, phase, path, sizeof path);
        if (access(path, F_OK) != 0)
            continue;
        present++;
        edr_status_t rs = edr_store_load(path, &r);
        if (rs == EDR_OK)
            rs = edr_record_check(&r, g_have_pub ? g_pub : NULL);
        if (rs == EDR_ERASED) {
            erased++;
            continue;
        }
        if (rs != EDR_OK) {
            char why[96];
            snprintf(why, sizeof why, "record does not verify (%s): kept as evidence",
                     edr_status_str(rs));
            log_refusal(ctp, what, why);
            return EPERM;
        }
        if (r.flags & EDR_FLAG_LOCKED) {
            log_refusal(ctp, what, "record is LOCKED (Part 563: may not be overwritten)");
            return EPERM;
        }
    }
    if (!present)
        return ENOENT;
    edr_store_path(g_dir, seq, EDR_PHASE_FULL, path, sizeof path);
    if (erased < present && access(path, F_OK) != 0) {
        /* phase 1 only: power was lost mid-crash, so it may be an airbag
         * crash that never got its LOCKED flag */
        log_refusal(ctp, what, "incomplete event (no phase-2 file): kept as evidence");
        return EPERM;
    }
    if (erased == present)
        return EALREADY;
    if (!g_allow_erase) {
        log_refusal(ctp, what, "maintenance mode (-E) is off");
        return EROFS;
    }
    int rc = edr_store_tombstone(g_dir, seq, g_have_pub ? g_pub : NULL);
    if (rc != 0) {
        LOG(SLOG2_ERROR, "erase %u for pid %d failed: %s", seq, (int)ctp->info.pid,
            strerror(-rc));
        return rc == -EBADMSG ? EPERM : -rc;
    }
    LOG(SLOG2_NOTICE, "ERASED unlocked event %u (tombstones, chain intact) for pid %d type %u/%s",
        seq, (int)ctp->info.pid, (unsigned)ctp->info.type_id, type_name(ctp->info.type_id));
    return EOK;
}

static int do_info(resmgr_context_t *ctp, struct edr_ocb *o, edr_mgr_info_t *out)
{
    memset(out, 0, sizeof *out);
    if (o->kind == NODE_REC) {
        out->seq = o->seq;
        out->nrecords = 1;
        if (o->len == sizeof(edr_record_t)) {
            static edr_record_t r;
            memcpy(&r, o->data, sizeof r);
            load_pubkey();
            out->status = (uint32_t)edr_record_check(&r, g_have_pub ? g_pub : NULL);
            out->flags = r.flags;
            out->max_dv_kmh = r.max_dv_kmh;
        } else {
            out->status = EDR_ERR_SIZE;
        }
        out->failures = !EDR_STATUS_GOOD((edr_status_t)out->status);
        return EOK;
    }
    uint8_t *txt;
    size_t len;
    int n = 0, f = 0;
    uint32_t last = 0;
    int st = build_list(&txt, &len, &n, &f, &last);
    if (st != EOK)
        return st;
    free(txt);
    (void)ctp;
    out->seq = last;
    out->nrecords = (uint32_t)n;
    out->failures = (uint32_t)f;
    return EOK;
}

static int edr_devctl(resmgr_context_t *ctp, io_devctl_t *msg, struct edr_ocb *o)
{
    int st = iofunc_devctl_default(ctp, msg, &o->hdr);
    if (st != (int)_RESMGR_DEFAULT)
        return st;
    if (!(o->hdr.ioflag & (_IO_FLAG_RD | _IO_FLAG_WR)))
        return EPERM;                            /* opened with no access */
    size_t payload = ctp->size > sizeof(msg->i) ? ctp->size - sizeof(msg->i) : 0;

    switch ((unsigned)msg->i.dcmd) {
    case DCMD_EDR_ERASE: {
        if (payload < sizeof(uint32_t))
            return EBADMSG;
        uint32_t seq;
        memcpy(&seq, _IO_INPUT_PAYLOAD(msg), sizeof seq);
        st = do_erase(ctp, o, seq);
        if (st != EOK)
            return st;
        memset(&msg->o, 0, sizeof msg->o);
        return _RESMGR_PTR(ctp, &msg->o, sizeof msg->o);
    }
    case DCMD_EDR_INFO: {
        char what[48], nm[16];
        snprintf(what, sizeof what, "info %s", node_name(o->kind, o->seq, nm, sizeof nm));
        st = check_perm(ctp, P_READ, what);
        if (st != EOK)
            return st;
        if (ctp->info.dstmsglen < (_Ssize64t)(sizeof(msg->o) + sizeof(edr_mgr_info_t)))
            return EINVAL;
        edr_mgr_info_t info;
        st = do_info(ctp, o, &info);
        if (st != EOK)
            return st;
        io_devctl_t *r = (io_devctl_t *)ctp->msg;
        memset(&r->o, 0, sizeof r->o);
        memcpy(_IO_OUTPUT_PAYLOAD(r), &info, sizeof info);
        r->o.nbytes = sizeof info;
        return _RESMGR_PTR(ctp, &r->o, sizeof(r->o) + sizeof info);
    }
    default:
        return ENOTTY;
    }
}

/* ---------------------------------------------------------------- start-up */

static void drop_abilities(int transitioned)
{
    /* Lock away what a read-only server never needs. Only effective without
     * a policy: a secpol type's abilities are locked by the policy, and
     * procnto ignores requests to change a locked ability (procnto -bl). */
    static const unsigned ids[] = {
        PROCMGR_AID_PATHSPACE, PROCMGR_AID_SPAWN, PROCMGR_AID_FORK,
        PROCMGR_AID_SETUID, PROCMGR_AID_SETGID, PROCMGR_AID_SPAWN_SETUID,
        PROCMGR_AID_SPAWN_SETGID, PROCMGR_AID_MEM_PHYS, PROCMGR_AID_IO,
        PROCMGR_AID_INTERRUPT, PROCMGR_AID_REBOOT, PROCMGR_AID_CLOCKSET,
        PROCMGR_AID_SETTYPEID, PROCMGR_AID_MAC_POLICY,
    };
    int bad = 0;
    for (size_t i = 0; i < sizeof ids / sizeof ids[0]; i++)
        if (procmgr_ability(0, PROCMGR_ADN_ROOT | PROCMGR_ADN_NONROOT | PROCMGR_AOP_DENY |
                               PROCMGR_AOP_LOCK | ids[i], PROCMGR_AID_EOL) != EOK)
            bad++;
    LOG(SLOG2_INFO, "%s; asked procnto to deny and lock %u abilities (%d refused)",
        transitioned ? "secpol type transition done" : "no secpol type transition",
        (unsigned)(sizeof ids / sizeof ids[0]), bad);
}

static int drop_user(const char *spec)
{
    char *end;
    long uid = strtol(spec, &end, 10);
    long gid = uid;
    if (*end == ':')
        gid = strtol(end + 1, &end, 10);
    if (*end || uid < 0 || gid < 0) {
        fprintf(stderr, "edr-mgr: bad -U %s (want uid[:gid])\n", spec);
        return -1;
    }
    gid_t g = (gid_t)gid;
    if (setgroups(1, &g) != 0 || setgid((gid_t)gid) != 0 || setuid((uid_t)uid) != 0) {
        fprintf(stderr, "edr-mgr: cannot switch to %ld:%ld: %s\n", uid, gid, strerror(errno));
        return -1;
    }
    return 0;
}

int main(int argc, char **argv)
{
    const char *mount = EDR_MGR_PATH, *user = NULL;
    int opt;
    while ((opt = getopt(argc, argv, "d:k:m:U:r:M:Ev")) != -1) {
        switch (opt) {
        case 'd': g_dir = optarg; break;
        case 'k': g_keyfile = optarg; break;
        case 'm': mount = optarg; break;
        case 'U': user = optarg; break;
        case 'r': g_read_gid = strtol(optarg, NULL, 10); break;
        case 'M': g_maint_gid = strtol(optarg, NULL, 10); break;
        case 'E': g_allow_erase = 1; break;
        case 'v': g_verbose = 1; break;
        default:
            fprintf(stderr, "usage: %s [-d dir] [-k pubkey] [-m path] [-U uid[:gid]] [-r gid] "
                    "[-M gid] [-E] [-v]\n", argv[0]);
            return 2;
        }
    }

    slog2_buffer_set_config_t cfg;
    memset(&cfg, 0, sizeof cfg);
    cfg.buffer_set_name = "edr_mgr";   /* slog2 maps "-" to "_" anyway */
    cfg.num_buffers = 2;
    cfg.verbosity_level = SLOG2_INFO;
    cfg.buffer_config[0].buffer_name = "edr_mgr";
    cfg.buffer_config[0].num_pages = 4;
    cfg.buffer_config[1].buffer_name = "denials";
    cfg.buffer_config[1].num_pages = 16;
    slog2_buffer_t bufs[2];
    if (slog2_register(&cfg, bufs, 0) == -1) {
        fprintf(stderr, "edr-mgr: slog2_register: %s (logging to stderr only)\n", strerror(errno));
    } else {
        g_log = bufs[0];
        g_dlog = bufs[1];
        slog2_set_default_buffer(g_log);
    }

    /* the policy (if any) lives at /proc/boot/secpol.bin */
    if (!secpol_open(NULL, SECPOL_USE_AS_DEFAULT) && errno != EBUSY)
        LOG(SLOG2_INFO, "no security policy file (%s): env/root fallback for edr:* checks",
            strerror(errno));
    for (int p = 0; p < P_COUNT; p++) {
        g_perm[p] = secpol_get_permission(NULL, EDR_SECPOL_CLASS, perm_names[p], 0);
        if (!g_perm[p])
            LOG(SLOG2_ERROR, "secpol_get_permission(%s, %s): %s -> always denied",
                EDR_SECPOL_CLASS, perm_names[p], strerror(errno));
    }
    g_otype = secpol_type_id();
    uint32_t policy_id = 0;
    secpol_get_policy_id(&policy_id);
    load_pubkey();

    dispatch_t *dpp = dispatch_create();
    if (!dpp) {
        LOG(SLOG2_ERROR, "dispatch_create: %s", strerror(errno));
        return 1;
    }
    static resmgr_connect_funcs_t cf;
    static resmgr_io_funcs_t iof;
    iofunc_func_init(_RESMGR_CONNECT_NFUNCS, &cf, _RESMGR_IO_NFUNCS, &iof);
    cf.open = edr_open;
    cf.unlink = edr_unlink;
    cf.rename = edr_rename;
    cf.mknod = edr_mknod;
    cf.link = edr_link;
    iof.read = edr_read;
    iof.read64 = edr_read;
    iof.write = edr_write;
    iof.write64 = edr_write;
    iof.devctl = edr_devctl;
    iof.chmod = edr_chmod;
    iof.chown = edr_chown;
    iof.utime = edr_utime;
    iof.utime64 = edr_utime;
    iof.space = edr_space;
    iof.acl = edr_acl;
    iof.mmap = edr_mmap;
    iof.openfd = edr_openfd;

    g_ocb_funcs.nfuncs = _IOFUNC_NFUNCS;
    g_ocb_funcs.ocb_calloc = ocb_calloc;
    g_ocb_funcs.ocb_free = ocb_free;
    g_mount.conf = IOFUNC_PC_ACL;           /* secpol mount_point rules may carry ACLs */
    g_mount.funcs = &g_ocb_funcs;
    attr_setup(&g_dir_attr, S_IFDIR | 0555, 1);
    attr_setup(&g_list_attr, S_IFREG | 0444, 2);

    resmgr_attr_t ra;
    memset(&ra, 0, sizeof ra);
    ra.nparts_max = 1;
    ra.msg_max_size = 2048;
    bool perms_set = false;
    /* like resmgr_attach(), plus owner/mode/ACL from a policy mount_point rule */
    int id = secpol_resmgr_attach(NULL, dpp, &ra, mount, _FTYPE_ANY, _RESMGR_FLAG_DIR,
                                  &cf, &iof, &g_dir_attr, &perms_set);
    if (id == -1) {
        LOG(SLOG2_ERROR, "attach %s: %s (needs pathspace ability + allow_attach)", mount,
            strerror(errno));
        return 1;
    }

    /* drop privileges now that the path is attached */
    if (user && drop_user(user) != 0)
        return 1;
    const char *start_type = type_name(g_otype);
    int transitioned = secpol_transition_type(NULL, NULL, 0) == 0;
    drop_abilities(transitioned);

    LOG(SLOG2_NOTICE, "serving %s for %s: policy id 0x%x, type %u/%s%s%s, uid %d, "
        "reader gid %ld, maintenance gid %ld, erase %s, key %s", mount, g_dir,
        (unsigned)policy_id, (unsigned)g_otype, start_type,
        transitioned ? " -> " : "", transitioned ? type_name(secpol_type_id()) : "",
        (int)getuid(), g_read_gid, g_maint_gid,
        g_allow_erase ? "MAINTENANCE (unlocked only, tombstones)" : "disabled",
        g_have_pub ? "pinned" : "not pinned yet");
    fprintf(stderr, "edr-mgr: serving %s (records %s, type %s, uid %d%s)\n", mount, g_dir,
            start_type, (int)getuid(), perms_set ? ", policy mount_point applied" : "");

    resmgr_context_t *ctp = resmgr_context_alloc(dpp);
    if (!ctp) {
        LOG(SLOG2_ERROR, "resmgr_context_alloc: %s", strerror(errno));
        return 1;
    }
    for (;;) {
        resmgr_context_t *c = resmgr_block(ctp);
        if (!c) {
            if (errno == EINTR)
                continue;
            LOG(SLOG2_ERROR, "resmgr_block: %s", strerror(errno));
            return 1;
        }
        ctp = c;
        resmgr_handler(ctp);
    }
}
