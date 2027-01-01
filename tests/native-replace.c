// Deterministic edits between preflight and commit, using real Stage-6 handles.
#ifdef __APPLE__
#define _DARWIN_C_SOURCE
#endif
#define _POSIX_C_SOURCE 200809L
#include <assert.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

extern uint64_t r6_alloc(uint64_t);
extern int64_t r6_free(uint64_t);
extern int64_t r6_set8(uint64_t, uint64_t, int64_t);
extern int64_t r6_migrate_regular(uint64_t);
extern int64_t r6_migrate_replace(uint64_t, uint64_t, uint64_t);

static uint64_t handle(const char *s) {
    size_t n = strlen(s);
    uint64_t h = r6_alloc(n);
    for (size_t i = 0; i < n; ++i) r6_set8(h, i, s[i]);
    return h;
}

static void put(const char *name, const char *s) {
    FILE *f = fopen(name, "wb");
    assert(f && fwrite(s, 1, strlen(s), f) == strlen(s) && !fclose(f));
}

static void check(const char *name, const char *s) {
    char buf[64];
    FILE *f = fopen(name, "rb");
    assert(f && fread(buf, 1, sizeof buf, f) == strlen(s));
    assert(!ferror(f) && !fclose(f) && !memcmp(buf, s, strlen(s)));
}

int64_t runelle_stage6_entry(void) {
    char dir[] = "migration check XXXXXX";
    assert(mkdtemp(dir) && chdir(dir) == 0);
    const char *file = "input file.runelle";
    uint64_t path = handle(file), old = handle("Int\r\n"), next = handle("i64\r\n");
    put(file, "Int\r\n");
    assert(r6_migrate_replace(path, old, next) != 0);
    assert(r6_migrate_regular(path));
    put(file, "abc\r\n");
    assert(r6_migrate_replace(path, old, next) != 0);
    check(file, "abc\r\n");
    // Stale expected bytes despite a stable file since preflight.
    assert(r6_migrate_regular(path));
    assert(r6_migrate_replace(path, old, next) != 0);
    put(file, "Int\r\n");
    assert(r6_migrate_regular(path));
    put("other", "Int\r\n");
    assert(!rename("other", file));
    assert(r6_migrate_replace(path, old, next) != 0);
    assert(r6_migrate_regular(path));
    assert(!chmod(file, 0700));
    assert(r6_migrate_replace(path, old, next) != 0);
    check(file, "Int\r\n");
    assert(r6_migrate_regular(path));
    assert(!rename(file, "other") && !symlink("other", file));
    assert(r6_migrate_replace(path, old, next) != 0);
    check("other", "Int\r\n");
    assert(!unlink(file) && !rename("other", file));
    assert(r6_migrate_regular(path));
    assert(!r6_migrate_replace(path, old, next));
    check(file, "i64\r\n");
    assert(r6_migrate_replace(path, next, old) != 0);
    assert(!unlink(file) && !chdir("..") && !rmdir(dir));
    r6_free(path);
    r6_free(old);
    r6_free(next);
    return 0;
}
