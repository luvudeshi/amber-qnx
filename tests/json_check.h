/* Amber - a strict JSON syntax checker for tests and the fuzzer (RFC 8259:
 * no NaN, no trailing commas, no control characters in strings).
 * SPDX-License-Identifier: Apache-2.0 */
#ifndef AMBER_JSON_CHECK_H
#define AMBER_JSON_CHECK_H

#include <ctype.h>
#include <string.h>

typedef struct {
    const char *p;
    int depth;
} jc_t;

static void jc_ws(jc_t *j)
{
    while (*j->p == ' ' || *j->p == '\n' || *j->p == '\t' || *j->p == '\r')
        j->p++;
}

static int jc_lit(jc_t *j, const char *w)
{
    size_t n = strlen(w);
    if (strncmp(j->p, w, n) != 0)
        return 0;
    j->p += n;
    return 1;
}

static int jc_string(jc_t *j)
{
    if (*j->p != '"')
        return 0;
    j->p++;
    while (*j->p && *j->p != '"') {
        if ((unsigned char)*j->p < 0x20)
            return 0;
        if (*j->p == '\\') {
            j->p++;
            if (*j->p == 'u') {
                for (int i = 1; i <= 4; i++)
                    if (!isxdigit((unsigned char)j->p[i]))
                        return 0;
                j->p += 4;
            } else if (!*j->p || !strchr("\"\\/bfnrt", *j->p)) {
                return 0;
            }
        }
        j->p++;
    }
    if (*j->p != '"')
        return 0;
    j->p++;
    return 1;
}

static int jc_digits(jc_t *j)
{
    if (!isdigit((unsigned char)*j->p))
        return 0;
    while (isdigit((unsigned char)*j->p))
        j->p++;
    return 1;
}

static int jc_number(jc_t *j)
{
    if (*j->p == '-')
        j->p++;
    if (*j->p == '0')
        j->p++;
    else if (!jc_digits(j))
        return 0;
    if (*j->p == '.') {
        j->p++;
        if (!jc_digits(j))
            return 0;
    }
    if (*j->p == 'e' || *j->p == 'E') {
        j->p++;
        if (*j->p == '+' || *j->p == '-')
            j->p++;
        if (!jc_digits(j))
            return 0;
    }
    return 1;
}

static int jc_value(jc_t *j);

static int jc_members(jc_t *j, char open, char close, int keyed)
{
    if (*j->p != open)
        return 0;
    j->p++;
    jc_ws(j);
    if (*j->p == close) {
        j->p++;
        return 1;
    }
    for (;;) {
        jc_ws(j);
        if (keyed) {
            if (!jc_string(j))
                return 0;
            jc_ws(j);
            if (*j->p != ':')
                return 0;
            j->p++;
        }
        if (!jc_value(j))
            return 0;
        if (*j->p == ',') {
            j->p++;
            continue;
        }
        if (*j->p == close) {
            j->p++;
            return 1;
        }
        return 0;
    }
}

static int jc_value(jc_t *j)
{
    int ok;
    jc_ws(j);
    if (++j->depth > 64)
        return 0;
    switch (*j->p) {
    case '{': ok = jc_members(j, '{', '}', 1); break;
    case '[': ok = jc_members(j, '[', ']', 0); break;
    case '"': ok = jc_string(j); break;
    case 't': ok = jc_lit(j, "true"); break;
    case 'f': ok = jc_lit(j, "false"); break;
    case 'n': ok = jc_lit(j, "null"); break;
    default:  ok = jc_number(j); break;
    }
    j->depth--;
    jc_ws(j);
    return ok;
}

/* 1 when s is exactly one JSON value (surrounding white space allowed). */
static inline int json_check(const char *s)
{
    jc_t j = { s, 0 };
    if (!jc_value(&j))
        return 0;
    return *j.p == 0;
}

#endif
