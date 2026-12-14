/* Amber - minimal test helpers.  SPDX-License-Identifier: Apache-2.0 */
#ifndef AMBER_CHECK_H
#define AMBER_CHECK_H

#include <stdio.h>
#include <stdlib.h>

static int check_failures;

#define CHECK(cond) do { \
    if (!(cond)) { \
        fprintf(stderr, "  FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond); \
        check_failures++; \
    } } while (0)

#define CHECK_MSG(cond, ...) do { \
    if (!(cond)) { \
        fprintf(stderr, "  FAIL %s:%d: %s: ", __FILE__, __LINE__, #cond); \
        fprintf(stderr, __VA_ARGS__); fputc('\n', stderr); \
        check_failures++; \
    } } while (0)

#define CHECK_DONE() do { \
    if (check_failures) { fprintf(stderr, "  %d check(s) failed\n", check_failures); return 1; } \
    printf("  ok\n"); return 0; } while (0)

/* make a fresh empty directory for a test */
#include <string.h>
#include <unistd.h>
static inline void test_tmpdir(char *out, size_t n, const char *name)
{
    snprintf(out, n, "build/host/testdata/%s", name);
    char cmd[600];
    snprintf(cmd, sizeof cmd, "rm -rf '%s' && mkdir -p '%s'", out, out);
    if (system(cmd) != 0) { perror("mkdir"); exit(2); }
}

#endif
