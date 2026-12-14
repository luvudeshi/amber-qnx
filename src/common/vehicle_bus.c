/*
 * Amber - vehicle bus implementation (POSIX shared memory; works on QNX 8.0
 * and on the macOS/Linux host build used for development and tests).
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "vehicle_bus.h"

#include <errno.h>
#include <fcntl.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

#define LOAD(p)      __atomic_load_n((p), __ATOMIC_ACQUIRE)
#define STORE(p, v)  __atomic_store_n((p), (v), __ATOMIC_RELEASE)
#define FENCE()      __atomic_thread_fence(__ATOMIC_SEQ_CST)

vehicle_bus_t *vbus_open(int create)
{
    int flags = O_RDWR | (create ? O_CREAT : 0);
    int fd = shm_open(VBUS_NAME, flags, 0660);
    if (fd < 0)
        return NULL;

    struct stat st;
    if (fstat(fd, &st) == 0 && st.st_size < (off_t)sizeof(vehicle_bus_t)) {
        if (!create || ftruncate(fd, sizeof(vehicle_bus_t)) != 0) {
            int e = errno;
            close(fd);
            errno = create ? e : EAGAIN; /* reader: creator not ready yet */
            return NULL;
        }
    }

    void *p = mmap(NULL, sizeof(vehicle_bus_t), PROT_READ | PROT_WRITE,
                   MAP_SHARED, fd, 0);
    close(fd);
    if (p == MAP_FAILED)
        return NULL;

    vehicle_bus_t *bus = p;
    if (create) {
        if (bus->magic != VBUS_MAGIC) {
            memset(bus, 0, sizeof(*bus));
            bus->version = 1;
            STORE(&bus->magic, VBUS_MAGIC);
        }
    } else if (LOAD(&bus->magic) != VBUS_MAGIC) {
        munmap(p, sizeof(vehicle_bus_t));
        errno = EAGAIN;
        return NULL;
    }
    return bus;
}

void vbus_publish(vehicle_bus_t *bus, const edr_sample_t *s)
{
    uint32_t w = __atomic_load_n(&bus->write_idx, __ATOMIC_RELAXED);
    bus->ring[w % VBUS_RING] = *s;
    STORE(&bus->write_idx, w + 1);          /* release: sample visible first */
}

int vbus_read_new(vehicle_bus_t *bus, uint32_t *next, edr_sample_t *out, int n,
                  uint32_t *overrun)
{
    uint32_t w = LOAD(&bus->write_idx);
    uint32_t r = *next;
    *overrun = 0;

    if (w - r > VBUS_RING - 8) {            /* fell too far behind: skip ahead */
        uint32_t nr = w - (VBUS_RING - 8);
        *overrun = nr - r;
        r = nr;
    }
    int k = 0;
    while (r != w && k < n) {
        out[k++] = bus->ring[r % VBUS_RING];
        r++;
    }
    /* If the writer lapped us while copying, the oldest copies may be torn. */
    uint32_t w2 = LOAD(&bus->write_idx);
    if (w2 - *next > VBUS_RING) {
        /* extremely unlikely with VBUS_RING of 2.56 s; report as overrun */
        *overrun += 1;
    }
    *next = r;
    return k;
}

int vbus_latest(vehicle_bus_t *bus, edr_sample_t *out)
{
    uint32_t w = LOAD(&bus->write_idx);
    if (w == 0)
        return 0;
    *out = bus->ring[(w - 1) % VBUS_RING];
    return 1;
}

void vbus_rec_store(vehicle_bus_t *bus, const rec_status_t *st)
{
    uint32_t s = __atomic_load_n(&bus->rec_seq, __ATOMIC_RELAXED);
    STORE(&bus->rec_seq, s + 1);            /* odd: write in progress */
    FENCE();
    memcpy((void *)&bus->rec, st, sizeof(*st));
    FENCE();
    STORE(&bus->rec_seq, s + 2);            /* even: stable */
}

void vbus_rec_load(vehicle_bus_t *bus, rec_status_t *st)
{
    for (int tries = 0; tries < 1000; tries++) {
        uint32_t a = LOAD(&bus->rec_seq);
        if (a & 1u)
            continue;
        FENCE();
        memcpy(st, (const void *)&bus->rec, sizeof(*st));
        FENCE();
        if (LOAD(&bus->rec_seq) == a)
            return;
    }
    memcpy(st, (const void *)&bus->rec, sizeof(*st)); /* best effort */
}
