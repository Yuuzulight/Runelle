#pragma once
#include "manifest.hpp"
#include <chrono>
#include <cstdlib>

namespace rn {
// One registry request per CLI invocation. Never restart the graph deadline
// when backtracking or opening a second transport connection.
using monotonic = std::chrono::steady_clock;
inline thread_local monotonic::time_point download_end;

inline void begin_downloads() {
    const char* value = std::getenv("RUNELLE_REGISTRY_TIMEOUT_MS");
    const auto ms = value ? decimal(value) : 60000;
    check(ms <= 60000, "registry timeout outside 1..60000 ms");
    download_end = monotonic::now() + std::chrono::milliseconds(ms);
}

inline long remaining_ms() {
    const auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(
        download_end - monotonic::now()).count();
    check(ms > 0, "download rejected: timeout");
    // Zero disables libcurl's timeout. Never pass a rounded-down zero.
    return ms < 20000 ? static_cast<long>(ms) : 20000L;
}
} // namespace rn
