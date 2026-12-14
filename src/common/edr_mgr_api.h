/*
 * Amber - client interface of edr-mgr, the /dev/edr resource manager.
 *
 * edr-mgr gives read-only access to the evidence store:
 *   /dev/edr          directory: "list" plus one entry per record ("1", "2"...)
 *   /dev/edr/list     text, one line per record file:
 *                     "seq phase locked max_dv_kmh status" (phase pre|full,
 *                     status OK, ERASED (tombstone) or the verification error)
 *   /dev/edr/<seq>    the raw sealed bytes of the event's most complete file
 *                     (event_<seq>_full.edr, else event_<seq>_pre.edr)
 * Writes, truncation, unlink, rename, chmod, chown etc. fail with EROFS.
 *
 * Every request is checked against a custom secpol permission class:
 *   class edr { read export erase };
 *     read    open anything under /dev/edr, read the directory and the list
 *     export  read the bytes of a sealed record
 *     erase   DCMD_EDR_ERASE (never succeeds for a locked record)
 * The object type in the check is edr-mgr's own type at start-up (secpol
 * "check by operation"), so the policy rules look like
 *     allow investigator_t edrmgr_t:edr { read export };
 * Denials return EPERM and are logged, rate limited per client, to slogger2
 * (slog2info -b edr_mgr; buffer "denials"). With -r/-M, POSIX permissions are
 * a second gate: /dev/edr is root:<reader gid> 0550, erase needs euid 0 or
 * the maintenance group.
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#ifndef AMBER_EDR_MGR_API_H
#define AMBER_EDR_MGR_API_H

#include <stdint.h>

#define EDR_MGR_PATH        "/dev/edr"
#define EDR_MGR_LIST_NAME   "list"

/* secpol custom permission class and permission names */
#define EDR_SECPOL_CLASS    "edr"
#define EDR_PERM_READ       "read"
#define EDR_PERM_EXPORT     "export"
#define EDR_PERM_ERASE      "erase"

/* DCMD_EDR_INFO reply */
typedef struct {
    uint32_t seq;          /* record fd: its seq; directory fd: highest seq   */
    uint32_t flags;        /* record fd: EDR_FLAG_* (LOCKED, AIRBAG)           */
    float    max_dv_kmh;   /* record fd: signed largest delta-V                */
    uint32_t status;       /* record fd: edr_status_t of the record alone     */
    uint32_t nrecords;     /* directory fd: number of records                 */
    uint32_t failures;     /* directory fd: records failing verification      */
} edr_mgr_info_t;

#ifdef __QNX__
#include <devctl.h>

/* Erase one event. Payload: uint32_t seq (0 = the record this fd is open
 * on). Needs edr:erase (and the maintenance group with -M); locked events and
 * files that fail verification are always refused (EPERM); an unlocked event
 * is only erased when edr-mgr runs with -E (maintenance mode), otherwise
 * EROFS. Erasing replaces each file with a tombstone, so the hash chain and
 * the sequence still verify; EALREADY if it is already erased. */
#define DCMD_EDR_ERASE  __DIOT(_DCMD_MISC, 0x41, uint32_t)

/* Information about the open record, or a summary for the directory. Needs
 * edr:read. */
#define DCMD_EDR_INFO   __DIOF(_DCMD_MISC, 0x42, edr_mgr_info_t)
#endif

#endif
