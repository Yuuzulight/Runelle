// Tool-private operations for the single-build Runelle driver. Never linked
// into the installed application runtime.
#include "graph-digest.hpp"
#include <cstring>
#include <filesystem>
#include <fstream>
#ifdef _WIN32
#define NOMINMAX
#include <windows.h>
#else
#include <cerrno>
#include <fcntl.h>
#include <sys/file.h>
#include <unistd.h>
#include <thread>
#include <chrono>
#endif

namespace fs = std::filesystem;
extern "C" uint8_t *r6_tether_enter(uint64_t, uint64_t *);
extern "C" int64_t r6_tether_exit(uint64_t);
extern "C" uint64_t r6_alloc(uint64_t);

extern "C" int64_t r6_graph_host() {
#if defined(_WIN32) && defined(_M_X64)
    return 3;
#elif defined(__APPLE__) && defined(__aarch64__)
    return 2;
#elif defined(__linux__) && defined(__aarch64__)
    return 1;
#elif defined(__linux__) && defined(__x86_64__)
    return 0;
#else
#error Unsupported graph host
#endif
}

static fs::path pathOf(uint64_t h) {
    char buf[4096];
    uint64_t size = 0;
    auto bytes = r6_tether_enter(h, &size);
    if (!bytes) return {};
    bool valid = size && size < sizeof buf && !std::memchr(bytes, 0, size);
    if (valid) std::memcpy(buf, bytes, size);
    r6_tether_exit(h);
    return valid ? fs::u8path(buf, buf + size) : fs::path{};
}

// Include the linker itself in cache identity, even for SDK binaries
// exceeding the runtime's bounded source read.
extern "C" uint64_t r6_graph_sha256(uint64_t h) try {
    auto path = pathOf(h);
    if (!fs::is_regular_file(path)) return 0;
    auto n = fs::file_size(path);
    if (n > 512ULL * 1024 * 1024) return 0;
    std::ifstream f(path, std::ios::binary);
    std::string data(static_cast<size_t>(n), '\0');
    if (!f.read(data.data(), static_cast<std::streamsize>(n)) ||
        f.peek() != std::char_traits<char>::eof() || f.bad()) return 0;
    auto digest = graph_digest::sha256(std::move(data));
    auto result = r6_alloc(digest.size());
    if (!result) return 0;
    auto bytes = r6_tether_enter(result, nullptr);
    if (!bytes) return 0;
    std::memcpy(bytes, digest.data(), digest.size());
    r6_tether_exit(result);
    return result;
} catch (...) { return 0; }

// Same lock domain as runelle2-graph. Hold through cache publication and
// release on process exit, including errors. Child tools never inherit it.
extern "C" int64_t r6_graph_lock(uint64_t h) try {
    auto dir = pathOf(h);
    if (!fs::is_directory(fs::symlink_status(dir))) return 1;
#ifdef _WIN32
    auto attrs = GetFileAttributesW(dir.c_str());
    if (attrs == INVALID_FILE_ATTRIBUTES || attrs & FILE_ATTRIBUTE_REPARSE_POINT) return 1;
    auto path = dir / L".graph.lock";
    for (int i = 0; i < 1200; ++i) {
        HANDLE file = CreateFileW(path.c_str(), GENERIC_WRITE | FILE_READ_ATTRIBUTES,
            0, nullptr, OPEN_ALWAYS, FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
        if (file != INVALID_HANDLE_VALUE) {
            BY_HANDLE_FILE_INFORMATION info{};
            if (GetFileInformationByHandle(file, &info) && info.nNumberOfLinks == 1 &&
                !(info.dwFileAttributes & (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DIRECTORY))
                && !info.nFileSizeHigh && !info.nFileSizeLow) return 0;
            CloseHandle(file);
            return 1;
        }
        if (GetLastError() != ERROR_SHARING_VIOLATION) return 1;
        Sleep(100);
    }
#else
    int fd = open(dir.c_str(), O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW);
    if (fd < 0) return 1;
    for (int i = 0; i < 1200; ++i) {
        if (!flock(fd, LOCK_EX | LOCK_NB)) return 0;
        if (errno != EWOULDBLOCK && errno != EINTR) break;
        std::this_thread::sleep_for(std::chrono::milliseconds(100));
    }
    close(fd);
#endif
    return 1;
} catch (...) { return 1; }

extern "C" int64_t r6_graph_executable(uint64_t h) try {
    auto path = pathOf(h);
    if (!fs::is_regular_file(fs::symlink_status(path))) return 0;
#ifdef _WIN32
    DWORD attr = GetFileAttributesW(path.c_str());
    return attr != INVALID_FILE_ATTRIBUTES && !(attr & FILE_ATTRIBUTE_REPARSE_POINT);
#else
    return access(path.c_str(), X_OK) == 0;
#endif
} catch (...) { return 0; }
