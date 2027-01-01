/* Run in an empty temporary directory. */
#define R6_NO_MAIN
#include "../bootstrap/linux/x64/stage6/runtime-stage6-vheap.c"
#include <assert.h>

static void expect_bytes(uint64_t h, const char *bytes, size_t len) {
    assert(h && r6_len(h) == len);
    for (size_t i = 0; i < len; ++i) assert(r6_get8(h, i) == (unsigned char)bytes[i]);
    r6_free(h);
}

int main(void) {
    uint64_t cwd = r6_cwd(), dir = io_bytes("r6-fixture", 10), dot = io_bytes(".", 1);
    uint64_t src = io_bytes("old", 3), dst = io_bytes("new", 3), data = io_bytes("A\0BC", 4);
    assert(cwd && r6_dir_list(data) == 0 && r6_chdir(data) == -1);
    assert(r6_remove(data) == -1 && r6_file_open(data, 1) == 0);
    assert(!r6_file_exists(dir));
    assert(!r6_mkdir(dir) && !r6_chdir(dir));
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
