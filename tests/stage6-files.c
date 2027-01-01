/* Run in an empty temporary directory. */
#define R6_NO_MAIN
#include "../bootstrap/linux/x64/stage6/runtime-stage6-vheap.c"
#include <assert.h>

static void expect_bytes(uint64_t h, const char *bytes, size_t len) {
    assert(h && r6_len(h) == len);
    for (size_t i = 0; i < len; ++i) assert(r6_get8(h, i) == (unsigned char)bytes[i]);
    r6_free(h);
}

/* Check the actual OS handle before the runtime closes it. */
static void check_private_file(int fd) {
#ifdef _WIN32
    DWORD flags = 0;
    assert(GetHandleInformation((HANDLE)_get_osfhandle(fd), &flags));
    assert(!(flags & HANDLE_FLAG_INHERIT));
#else
    int flags = fcntl(fd, F_GETFD);
    assert(flags >= 0 && (flags & FD_CLOEXEC));
#endif
}

static void check_inheritance(uint64_t path) {
    R6Path *p = r6_native_path(path);
    assert(p);
    for (int writing = 1; writing >= 0; --writing) {
#ifdef _WIN32
        FILE *fp = r6_open_whole(p, writing);
        assert(fp);
        check_private_file(_fileno(fp));
        assert(!fclose(fp));
#else
        int fd = r6_open_whole(p, writing);
        assert(fd >= 0);
        check_private_file(fd);
        assert(!close(fd));
#endif
    }
    free(p);
    uint64_t stream = r6_file_open(path, 0);
    R6File *file = io_acquire(R6_FILE_KIND, stream);
    assert(file);
    check_private_file(file->fd);
    io_release(stream);
    assert(!r6_file_close(stream) && !r6_remove(path));
}

static r6_atomic_i64_t start_create;

static int64_t try_create(int64_t path) {
    while (!r6_atomic_load_i64(&start_create)) r6_sleep_ms(1);
    uint64_t file = r6_file_open((uint64_t)path, 5);
    if (!file) return 0;
    uint64_t bytes = io_bytes("A\0BC", 4);
    assert(!r6_stream_read(file, 1) && !r6_mmap(file, 0, 0));
    assert(r6_stream_write(file, bytes) == 4 && !r6_fsync(file));
    assert(!r6_file_close(file));
    r6_free(bytes);
    return 1;
}

static void check_create(void) {
    /* A supplementary UTF-8 character exercises conversion to a UTF-16 pair. */
    const char name[] = "fresh \xf0\x9f\x8c\x99";
    uint64_t path = io_bytes(name, sizeof(name) - 1);
    uint64_t other = io_bytes("other", 5);
    assert(!r6_file_open(path, -1) && !r6_file_open(path, 6));
    assert(!r6_file_open(path, 4) && !r6_file_exists(path));
    uint64_t workers[8];
    r6_thread_fn_t fn = try_create;
    uintptr_t addr;
    memcpy(&addr, &fn, sizeof(addr));
    r6_atomic_init_i64(&start_create, 0);
    for (int i = 0; i < 8; ++i) workers[i] = r6_thread_spawn(addr, (int64_t)path);
    r6_atomic_store_i64(&start_create, 1);
    int64_t won = 0;
    for (int i = 0; i < 8; ++i) won += r6_thread_join(workers[i]);
    assert(won == 1 && r6_file_exists(path) && r6_file_mtime_ns(path));
    assert(!r6_file_open(path, 5));
    expect_bytes(r6_file_read(path), "A\0BC", 4);

    /* Saturate the token table without consuming OS descriptors. */
    uint64_t ids[1024];
    for (int i = 0; i < 1024; ++i) {
        ids[i] = io_register(R6_FILE_KIND, &ids[i]);
        assert(ids[i]);
    }
    assert(!r6_file_open(other, 5) && !r6_file_exists(other));
    assert(!r6_file_open(path, 1));
    expect_bytes(r6_file_read(path), "A\0BC", 4);
    for (int i = 0; i < 1024; ++i) assert(io_take(R6_FILE_KIND, ids[i]) == &ids[i]);

    uint64_t file = r6_file_open(path, 0);
    assert(file && r6_seek(file, 1, 0) == 1);
    uint64_t snapshot = r6_mmap(file, 0, 4);
    assert(r6_seek(file, 0, 1) == 1);
    uint64_t empty = io_bytes("", 0);
    assert(!r6_file_write(path, empty));
    assert(!r6_mmap(file, 0, 4) && r6_seek(file, 0, 1) == 1);
    assert(!r6_file_close(file) && !r6_remove(path));
    expect_bytes(snapshot, "A\0BC", 4);
    assert(!r6_file_write(path, other));
    file = r6_file_open(path, 0);
    assert(file);
    expect_bytes(r6_stream_read(file, 5), "other", 5);
    assert(!r6_file_close(file) && !r6_remove(path));
#ifdef _WIN32
    uint64_t bad = io_bytes("\xff", 1);
    assert(!r6_file_open(bad, 5) && r6_file_write(bad, other) == -1);
    assert(!r6_file_exists(bad) && !r6_file_mtime_ns(bad) && !r6_file_read(bad));
    r6_free(bad);
#else
    assert(!symlink("missing-target", name));
    assert(!r6_file_open(path, 5) && !r6_remove(path));
    assert(access("missing-target", F_OK) == -1 && errno == ENOENT);
#endif
    r6_free(path); r6_free(other); r6_free(empty);
}

int main(void) {
    uint64_t cwd = r6_cwd(), dir = io_bytes("r6-fixture", 10), dot = io_bytes(".", 1);
    uint64_t src = io_bytes("old", 3), dst = io_bytes("new", 3), data = io_bytes("A\0BC", 4);
    assert(cwd && r6_dir_list(data) == 0 && r6_chdir(data) == -1);
    assert(r6_remove(data) == -1 && r6_file_open(data, 1) == 0);
    assert(!r6_file_exists(dir));
    assert(!r6_mkdir(dir) && !r6_chdir(dir));
    check_create();
    check_inheritance(src);
    expect_bytes(r6_dir_list(dot), "", 0);
    assert(!r6_file_open(src, 0) && !r6_file_open(src, 4));
    uint64_t out = r6_file_open(src, 1);
    assert(out && !r6_stream_read(out, 1) && !r6_mmap(out, 0, 1));
    assert(r6_mkdir(src) == -1);
    assert(r6_stream_write(out, data) == 4 && !r6_fsync(out));
    assert(!r6_file_close(out) && r6_file_close(out) == -1);
    assert(!r6_rename(src, dst) && r6_rename(src, dst) == -1);
    assert(!r6_dir_list(dst));
    expect_bytes(r6_dir_list(dot), "new\0", 4);
    uint64_t in = r6_file_open(dst, 3);
    assert(in && in != out && r6_seek(out, 0, 0) == -1);
    assert(r6_file_close(data) == -1 && r6_seek(in, 0, 3) == -1);
    assert(io_acquire(R6_FILE_KIND, in));
    assert(r6_file_close(in) == -1 && !r6_stream_read(in, 1));
    io_release(in);
    expect_bytes(r6_stream_read(in, 2), "A\0", 2);
    uint64_t snapshot = r6_mmap(in, 1, 3);
    assert(!r6_mmap(in, 2, 3) && !r6_mmap(in, UINT64_MAX, 1));
    assert(!r6_stream_read(in, UINT64_MAX) && !r6_mmap(in, 0, UINT64_MAX));
    expect_bytes(r6_mmap(in, 4, 0), "", 0);
    assert(r6_seek(in, 0, 1) == 2);
    expect_bytes(r6_stream_read(in, 5), "BC", 2);
    expect_bytes(r6_stream_read(in, 1), "", 0);
    assert(r6_seek(in, -1, 2) == 3 && r6_stream_write(in, data) == 4);
    assert(!r6_file_close(in));
    expect_bytes(snapshot, "\0BC", 3);
    uint64_t append = r6_file_open(dst, 2);
    assert(append && r6_seek(append, 0, 0) == 0 && r6_stream_write(append, data) == 4);
    assert(!r6_file_close(append));
    in = r6_file_open(dst, 0);
    assert(in && r6_stream_write(in, data) == -1 && r6_fsync(in) == -1);
    expect_bytes(r6_stream_read(in, 32), "A\0BA\0BCA\0BC", 11);
    assert(!r6_file_close(in) && !r6_remove(dst) && r6_remove(dst) == -1);
    assert(!r6_chdir(cwd) && !r6_remove(dir));
    r6_free(cwd); r6_free(dir); r6_free(dot);
    r6_free(src); r6_free(dst); r6_free(data);
    assert(!r6_vheap_live_handles());
    puts("stage6 files passed");
}
