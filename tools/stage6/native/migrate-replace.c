// Tool-private file operations missing from the Stage-6 stream interface.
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
#elif defined(_WIN32)
#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0601
#endif
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stddef.h>
#include <stdio.h>
#include <string.h>
#include <wchar.h>

extern uint8_t *r6_tether_enter(uint64_t, uint64_t *);
extern int64_t r6_tether_exit(uint64_t);

typedef struct {
    DWORD serial;
    DWORD high;
    DWORD low;
} Identity;

typedef struct {
    Identity id;
    FILE_BASIC_INFO basic;
    DWORD size;
    DWORD security_size;
    // Self-relative descriptor including owner, group and discretionary ACL.
    DWORD security[4096];
} FileState;

typedef struct {
    wchar_t path[MAX_PATH];
    Identity parent;
    FileState file;
} Snapshot;

static Snapshot previous;
static int pending;

static int identity(HANDLE h, Identity *id, int directory, DWORD *size) {
    BY_HANDLE_FILE_INFORMATION info;
    if (GetFileType(h) != FILE_TYPE_DISK || !GetFileInformationByHandle(h, &info) ||
        (info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) ||
        !!(info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != directory ||
        !(info.nFileIndexHigh || info.nFileIndexLow)) return 0;
    if (!directory) {
        if (info.nNumberOfLinks != 1 || info.nFileSizeHigh || info.nFileSizeLow > 16777216 ||
            (info.dwFileAttributes & ~(FILE_ATTRIBUTE_ARCHIVE | FILE_ATTRIBUTE_NORMAL |
                                       FILE_ATTRIBUTE_NOT_CONTENT_INDEXED))) return 0;
        *size = info.nFileSizeLow;
    }
    id->serial = info.dwVolumeSerialNumber;
    id->high = info.nFileIndexHigh;
    id->low = info.nFileIndexLow;
    return 1;
}

static int same_id(const Identity *a, const Identity *b) {
    return a->serial == b->serial && a->high == b->high && a->low == b->low;
}

// Windows can default to an owner group. Accept only the caller's user
// or default token owner and require an identical descriptor on the new file.
static int owned(PSECURITY_DESCRIPTOR sd) {
    PSID owner;
    PACL acl;
    BOOL present, inherited;
    HANDLE token;
    if (!GetSecurityDescriptorOwner(sd, &owner, &inherited) || !owner ||
        !GetSecurityDescriptorDacl(sd, &present, &acl, &inherited) || !present || !acl ||
        !OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) return 0;
    union {
        TOKEN_USER user;
        TOKEN_OWNER primary;
        BYTE bytes[sizeof(TOKEN_USER) + SECURITY_MAX_SID_SIZE];
    } buf;
    DWORD n;
    int ok = (GetTokenInformation(token, TokenUser, &buf, sizeof buf, &n) &&
              EqualSid(owner, buf.user.User.Sid)) ||
             (GetTokenInformation(token, TokenOwner, &buf, sizeof buf, &n) &&
              EqualSid(owner, buf.primary.Owner));
    CloseHandle(token);
    return ok;
}

static int observe(HANDLE file, FileState *s) {
    union { FILE_STREAM_INFO stream; BYTE bytes[1024]; } streams;
    static const wchar_t data[] = L"::$DATA";
    if (!identity(file, &s->id, 0, &s->size) ||
        !GetFileInformationByHandleEx(file, FileBasicInfo, &s->basic, sizeof s->basic) ||
        !GetFileInformationByHandleEx(file, FileStreamInfo, &streams, sizeof streams) ||
        streams.stream.NextEntryOffset ||
        streams.stream.StreamNameLength != sizeof data - sizeof(wchar_t) ||
        memcmp(streams.stream.StreamName, data, sizeof data - sizeof(wchar_t))) return 0;
    memset(s->security, 0, sizeof s->security);
    return GetKernelObjectSecurity(file, OWNER_SECURITY_INFORMATION | GROUP_SECURITY_INFORMATION |
               DACL_SECURITY_INFORMATION, s->security, sizeof s->security, &s->security_size) &&
           owned(s->security);
}

static int same_policy(const FileState *a, const FileState *b) {
    return a->basic.FileAttributes == b->basic.FileAttributes &&
           a->security_size == b->security_size &&
           !memcmp(a->security, b->security, a->security_size);
}

static int unchanged(HANDLE file, const FileState *s) {
    FileState now;
    return observe(file, &now) && same_id(&s->id, &now.id) &&
           s->size == now.size && same_policy(s, &now) &&
           s->basic.CreationTime.QuadPart == now.basic.CreationTime.QuadPart &&
           s->basic.LastWriteTime.QuadPart == now.basic.LastWriteTime.QuadPart &&
           s->basic.ChangeTime.QuadPart == now.basic.ChangeTime.QuadPart;
}

static int reserved(const wchar_t *s, size_t n) {
    size_t i = 0;
    while (i < n && s[i] != L'.') ++i;
    while (i && s[i - 1] == L' ') --i;
    if (i == 3 && (!_wcsnicmp(s, L"CON", i) || !_wcsnicmp(s, L"PRN", i) ||
                   !_wcsnicmp(s, L"AUX", i) || !_wcsnicmp(s, L"NUL", i))) return 1;
    if (i == 4 && s[3] >= L'0' && s[3] <= L'9' &&
        (!_wcsnicmp(s, L"COM", 3) || !_wcsnicmp(s, L"LPT", 3))) return 1;
    return (i == 6 && !_wcsnicmp(s, L"CONIN$", 6)) ||
           (i == 7 && !_wcsnicmp(s, L"CONOUT$", 7));
}

// No UNC, DOS devices, drive-relative paths, NT namespace, alternate streams,
// traversal or Win32 trailing-dot/space normalization. The installed tools'
// CRT argv uses the host code page, so require ASCII for write paths.
static int path_for(uint64_t path, wchar_t *full) {
    uint64_t n;
    const uint8_t *p = r6_tether_enter(path, &n);
    wchar_t raw[MAX_PATH];
    int ok = n > 0 && n < MAX_PATH;
    for (size_t i = 0; ok && i < n; ++i) {
        if (p[i] < 32 || p[i] > 126 || strchr("*?\"<>|", p[i])) ok = 0;
        raw[i] = p[i] == '/' ? L'\\' : (wchar_t)p[i];
    }
    r6_tether_exit(path);
    if (!ok) return 0;
    raw[n] = 0;
    wchar_t *start = raw;
    if (raw[0] == L'\\') return 0;
    if (raw[1] == L':') {
        if (raw[2] != L'\\' || !wcschr(L"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ", raw[0])) return 0;
        start += 3;
    }
    if (wcschr(start, L':')) return 0;
    for (;;) {
        wchar_t *end = wcschr(start, L'\\');
        size_t len = end ? (size_t)(end - start) : wcslen(start);
        if (!len || reserved(start, len) || start[len-1] == L' ' ||
            (start[len-1] == L'.' && !(len == 1 && end))) return 0;
        if (!end) break;
        start = end + 1;
    }
    DWORD count = GetFullPathNameW(raw, MAX_PATH, full, NULL);
    if (count < 4 || count >= MAX_PATH || full[0] == L'\\' ||
        full[1] != L':' || full[2] != L'\\') return 0;
    wchar_t volume[] = {full[0], L':', L'\\', 0}, fs[32];
    return GetDriveTypeW(volume) == DRIVE_FIXED &&
           GetVolumeInformationW(volume, NULL, 0, NULL, NULL, NULL, fs, 32) &&
           wcscmp(fs, L"NTFS") == 0;
}

// Hold the final parent open without delete sharing through the rename.
static HANDLE parent_of(const wchar_t *path, Identity *parent) {
    wchar_t prefix[MAX_PATH];
    memcpy(prefix, path, (wcslen(path) + 1) * sizeof(wchar_t));
    HANDLE dir = INVALID_HANDLE_VALUE;
    for (wchar_t *part = prefix + 2; *part; ++part) {
        if (*part != L'\\') continue;
        if (dir != INVALID_HANDLE_VALUE) CloseHandle(dir);
        wchar_t *cut = part == prefix + 2 ? part + 1 : part;
        wchar_t saved = *cut;
        *cut = 0;
        dir = CreateFileW(prefix, FILE_READ_ATTRIBUTES, FILE_SHARE_READ | FILE_SHARE_WRITE,
                          NULL, OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT |
                          FILE_FLAG_BACKUP_SEMANTICS, NULL);
        *cut = saved;
        if (dir == INVALID_HANDLE_VALUE) break;
        if (!identity(dir, parent, 1, NULL)) {
            CloseHandle(dir);
            return INVALID_HANDLE_VALUE;
        }
    }
    return dir;
}

static HANDLE open_input(const wchar_t *name) {
    return CreateFileW(name, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING,
                       FILE_FLAG_OPEN_REPARSE_POINT, NULL);
}

static int matches(HANDLE file, const uint8_t *data, DWORD n) {
    BYTE buf[16384];
    LARGE_INTEGER zero;
    zero.QuadPart = 0;
    if (!SetFilePointerEx(file, zero, NULL, FILE_BEGIN)) return 0;
    for (;;) {
        DWORD got;
        if (!ReadFile(file, buf, sizeof buf, &got, NULL)) return 0;
        if (!got) return !n;
        if (got > n || memcmp(buf, data, got)) return 0;
        data += got;
        n -= got;
    }
}

static int save(HANDLE *input, const Snapshot *s, const BYTE *before,
                const BYTE *after, DWORD count) {
    wchar_t name[MAX_PATH];
    size_t prefix = (size_t)(wcsrchr(s->path, L'\\') - s->path) + 1;
    if (prefix + 40 >= MAX_PATH) return 0;
    memcpy(name, s->path, prefix * sizeof(wchar_t));
    HANDLE output = INVALID_HANDLE_VALUE;
    for (unsigned i = 0; i < 100; ++i) {
        swprintf(name + prefix, MAX_PATH - prefix, L".r6-migrate-%lu-%u.tmp", GetCurrentProcessId(), i);
        output = CreateFileW(name, GENERIC_READ | GENERIC_WRITE | DELETE, 0, NULL, CREATE_NEW,
                             FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT, NULL);
        if (output != INVALID_HANDLE_VALUE || GetLastError() != ERROR_FILE_EXISTS) break;
    }
    if (output == INVALID_HANDLE_VALUE) return 0;
    int ok = 0;
    FileState tmp;
    DWORD written;
    FILE_BASIC_INFO attr = {0};
    union { FILE_RENAME_INFO info; BYTE bytes[sizeof(FILE_RENAME_INFO) + MAX_PATH * sizeof(wchar_t)]; } move = {0};
    attr.FileAttributes = s->file.basic.FileAttributes;
    if (!observe(output, &tmp) || tmp.security_size != s->file.security_size ||
        memcmp(tmp.security, s->file.security, tmp.security_size) ||
        !WriteFile(output, after, count, &written, NULL) || written != count ||
        !SetFileInformationByHandle(output, FileBasicInfo, &attr, sizeof attr) ||
        !FlushFileBuffers(output) || !observe(output, &tmp) || !same_policy(&tmp, &s->file) ||
        !matches(output, after, count) || !matches(*input, before, s->file.size) ||
        !unchanged(*input, &s->file)) goto done;

    // Rename the still-open temporary by handle. Win32 requires closing
    // the destination before replacing it. The last check and rename cannot
    // be one operation, so the directory must be trusted and idle.
    move.info.ReplaceIfExists = TRUE;
    move.info.FileNameLength = (DWORD)(wcslen(s->path) * sizeof(wchar_t));
    memcpy(move.info.FileName, s->path, move.info.FileNameLength);
    CloseHandle(*input);
    *input = INVALID_HANDLE_VALUE;
    ok = SetFileInformationByHandle(output, FileRenameInfo, &move, sizeof move);
done:
    if (!ok) {
        FILE_DISPOSITION_INFO remove = {TRUE};
        SetFileInformationByHandle(output, FileDispositionInfo, &remove, sizeof remove);
    }
    CloseHandle(output);
    return ok;
}

static int inspect(uint64_t path, uint64_t before, uint64_t after, int replace) {
    Snapshot s;
    if (!path_for(path, s.path) || (replace && wcscmp(previous.path, s.path))) return 0;
    HANDLE dir = parent_of(s.path, &s.parent);
    if (dir == INVALID_HANDLE_VALUE) return 0;
    HANDLE file = open_input(s.path);
    int ok = 0;
    if (file != INVALID_HANDLE_VALUE) {
        if (!replace && observe(file, &s.file)) {
            previous = s;
            ok = 1;
        } else if (replace && same_id(&s.parent, &previous.parent) && unchanged(file, &previous.file)) {
            uint64_t n, m;
            const BYTE *a = r6_tether_enter(before, &n);
            const BYTE *b = r6_tether_enter(after, &m);
            if (n == previous.file.size && m <= 16777216 && matches(file, a, (DWORD)n) &&
                unchanged(file, &previous.file)) {
                ok = (n == m && (!n || !memcmp(a, b, (size_t)n))) ||
                     save(&file, &previous, a, b, (DWORD)m);
            }
            r6_tether_exit(after);
            r6_tether_exit(before);
        }
        if (file != INVALID_HANDLE_VALUE) CloseHandle(file);
    }
    CloseHandle(dir);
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
