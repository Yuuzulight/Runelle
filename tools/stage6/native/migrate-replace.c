// Tool-private POSIX operations missing from the Stage-6 stream interface.
// Only the single-threaded migrator links this adapter. One outstanding
// preflight per process. The caller owns all handles and migration policy.
#ifdef __APPLE__
#define _DARWIN_C_SOURCE
#endif
#define _POSIX_C_SOURCE 200809L
#include <stdint.h>
#if defined(__linux__) || defined(__APPLE__)
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/xattr.h>
#include <unistd.h>
#ifdef __APPLE__
#include <sys/acl.h>
#endif

extern uint8_t *r6_tether_enter(uint64_t, uint64_t *);
extern int64_t r6_tether_exit(uint64_t);

typedef struct {
    struct stat parent, file;
    char path[4096];
} Snapshot;

static Snapshot previous;
static int pending;

static int same(const struct stat *a, const struct stat *b) {
    return a->st_dev == b->st_dev && a->st_ino == b->st_ino &&
           a->st_uid == b->st_uid && a->st_gid == b->st_gid &&
           a->st_size == b->st_size && a->st_mode == b->st_mode &&
           a->st_nlink == b->st_nlink && a->st_ctime == b->st_ctime &&
#ifdef __APPLE__
           a->st_ctimespec.tv_nsec == b->st_ctimespec.tv_nsec;
#else
           a->st_ctim.tv_nsec == b->st_ctim.tv_nsec;
#endif
}

static int plain(int fd) {
#ifdef __APPLE__
    if (flistxattr(fd, NULL, 0, 0) != 0) return 0;
    acl_t acl = acl_get_fd_np(fd, ACL_TYPE_EXTENDED);
    if (!acl) return errno == ENOENT;
    acl_free(acl);
    return 0;
#else
    return flistxattr(fd, NULL, 0) == 0;
#endif
}

// Walk one component at a time. O_NOFOLLOW on the final name alone would
// allow a symlink higher in the directory hierarchy.
static int directory(char *path, char **leaf) {
    const int flags = O_DIRECTORY | O_RDONLY | O_NOFOLLOW | O_CLOEXEC;
    int dir = open(*path == '/' ? "/" : ".", flags);
    char *slash;
    while (dir >= 0 && (slash = strchr(path, '/')) != NULL) {
        *slash = 0;
        if (*path && strcmp(path, ".")) {
            int next = !strcmp(path, "..") ? -1 : openat(dir, path, flags);
            close(dir);
            dir = next;
        }
        path = slash + 1;
    }
    *leaf = path;
    return dir;
}

static int matches(int fd, const uint8_t *data, uint64_t len) {
    uint8_t buf[16384];
    for (;;) {
        ssize_t n = read(fd, buf, sizeof buf);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) return n == 0 && len == 0;
        if ((uint64_t)n > len || memcmp(buf, data, (size_t)n)) return 0;
        len -= (uint64_t)n;
        data += n;
    }
}

static int save(int dir, const char *leaf, int input, const struct stat *orig,
                const uint8_t *before, uint64_t size, const uint8_t *after, uint64_t count) {
    int fd = -1, result = 0;
    char tmp[80];
    for (int i = 0; i < 100; ++i) {
        snprintf(tmp, sizeof tmp, ".r6-migrate-%ld-%d.tmp", (long)getpid(), i);
        fd = openat(dir, tmp, O_CREAT | O_EXCL | O_WRONLY | O_CLOEXEC, 0600);
        if (fd >= 0 || errno != EEXIST) break;
    }
    if (fd < 0) return 0;
    while (count) {
        ssize_t n = write(fd, after, count);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) goto cleanup;
        after += n;
        count -= (uint64_t)n;
    }
    struct stat out, check;
    if (fstat(fd, &out) || (out.st_gid != orig->st_gid && fchown(fd, (uid_t)-1, orig->st_gid)) ||
        fchmod(fd, orig->st_mode & 0777) || !plain(fd) || fsync(fd) || fstat(fd, &out) ||
        out.st_uid != orig->st_uid || out.st_gid != orig->st_gid ||
        out.st_mode != orig->st_mode || out.st_nlink != 1) goto cleanup;
    int closed = close(fd);
    fd = -1;
    if (closed || lseek(input, 0, SEEK_SET) < 0 || !matches(input, before, size) ||
        fstatat(dir, tmp, &check, AT_SYMLINK_NOFOLLOW) || !same(&check, &out) ||
        fstatat(dir, leaf, &check, AT_SYMLINK_NOFOLLOW) || !same(&check, orig)) goto cleanup;
    // An idle trusted directory is required. renameat is atomic but another
    // writer could change the entry after the last check. No crash-durability claim.
    result = renameat(dir, tmp, dir, leaf) == 0;
cleanup:
    if (fd >= 0) close(fd);
    if (!result) unlinkat(dir, tmp, 0);
    return result;
}

static int inspect(uint64_t path, uint64_t before, uint64_t after, int replace) {
    Snapshot s;
    uint64_t len;
    const uint8_t *raw = r6_tether_enter(path, &len);
    int valid = len && len < sizeof s.path && !memchr(raw, 0, len);
    if (valid) {
        memcpy(s.path, raw, len);
        s.path[len] = 0;
    }
    r6_tether_exit(path);
    if (!valid || (replace && strcmp(previous.path, s.path))) return 0;
    char copy[sizeof s.path], *name;
    strcpy(copy, s.path);
    int dir = directory(copy, &name);
    if (dir < 0) return 0;
    int fd = -1, ok = 0;
    struct stat check;
    if (fstat(dir, &s.parent) || fstatat(dir, name, &s.file, AT_SYMLINK_NOFOLLOW) ||
        !S_ISREG(s.file.st_mode) || s.file.st_nlink != 1 || s.file.st_uid != geteuid() ||
        (s.file.st_mode & 07000) || s.file.st_size > 16777216) goto done;
    fd = openat(dir, name, O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK);
    if (fd < 0 || fstat(fd, &check) || !same(&check, &s.file) || !plain(fd)) goto done;
    if (!replace) {
        previous = s;
        ok = 1;
    } else if (s.parent.st_ino == previous.parent.st_ino &&
               s.parent.st_dev == previous.parent.st_dev && same(&s.file, &previous.file)) {
        uint64_t n, m;
        const uint8_t *a = r6_tether_enter(before, &n);
        const uint8_t *b = r6_tether_enter(after, &m);
        if (matches(fd, a, n) && !fstat(fd, &check) && same(&s.file, &check)) {
            ok = (n == m && (!n || !memcmp(a, b, n))) || save(dir, name, fd, &s.file, a, n, b, m);
        }
        r6_tether_exit(after);
        r6_tether_exit(before);
    }
done:
    if (fd >= 0) close(fd);
    close(dir);
    return ok;
}

int64_t r6_migrate_regular(uint64_t path) {
    pending = inspect(path, 0, 0, 0);
    return pending;
}

int64_t r6_migrate_replace(uint64_t path, uint64_t before, uint64_t after) {
    if (!pending) return 1;
    pending = 0;
    return !inspect(path, before, after, 1);
}
#else
int64_t r6_migrate_regular(uint64_t path) { (void)path; return 0; }
int64_t r6_migrate_replace(uint64_t path, uint64_t before, uint64_t after) {
    (void)path; (void)before; (void)after;
    return 1;
}
#endif
