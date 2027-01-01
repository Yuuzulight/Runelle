#pragma once
// Optional adapter. No library calls are made in locked mode.
#include "network-budget.hpp"
#include <curl/curl.h>
#include <strings.h>
#include <algorithm>
#include <cstdlib>
#include <memory>
#include <stdexcept>
#include <string>

namespace rn {
struct response {
    std::string body;
    size_t limit;
    bool yanked = false;
};

inline size_t receive(char* p, size_t size, size_t n, void* ctx) noexcept {
    auto& out = *static_cast<response*>(ctx);
    if (!size || n > (out.limit - out.body.size()) / size) return 0;
    try { out.body.append(p, size * n); }
    catch (...) { return 0; }
    return size * n;
}

inline size_t header(char* p, size_t size, size_t n, void* ctx) noexcept {
    try {
        std::string line(p, size * n);
        if (line.size() >= 17 && strncasecmp(p, "X-Runelle-Yanked:", 17) == 0) {
            auto value = line.substr(17);
            value.erase(std::remove_if(value.begin(), value.end(),
                [](char c){return c==' ' || c=='\t' || c=='\r' || c=='\n';}), value.end());
            if (value != "false") static_cast<response*>(ctx)->yanked = true;
        }
        return size * n;
    } catch (...) { return 0; }
}

inline std::string get(const std::string& url, size_t limit, bool test) {
    using Client = std::unique_ptr<CURL, decltype(&curl_easy_cleanup)>;
    Client c(curl_easy_init(), curl_easy_cleanup);
    if (!c) throw std::runtime_error("transport unavailable");
    response out{"",limit};
    auto set = [&](CURLoption opt, auto value) {
        if (curl_easy_setopt(c.get(), opt, value) != CURLE_OK)
            throw std::runtime_error("transport configuration");
    };
    set(CURLOPT_URL, url.c_str());
    const bool plain = test && url.rfind("http://127.0.0.1:",0)==0;
    set(CURLOPT_PROTOCOLS_STR, plain ? "http" : "https");
    if (test && !plain) {
        const auto ca = std::getenv("RUNELLE_TEST_CA");
        if (!ca || !*ca) throw std::runtime_error("test TLS requires RUNELLE_TEST_CA");
        set(CURLOPT_CAINFO,ca);
    }
    set(CURLOPT_PROXY, "");
    set(CURLOPT_FOLLOWLOCATION, 0L);
    set(CURLOPT_SSL_VERIFYPEER, 1L);
    set(CURLOPT_SSL_VERIFYHOST, 2L);
    set(CURLOPT_CONNECTTIMEOUT, 5L);
    const auto* version=curl_version_info(CURLVERSION_NOW);
    check(version && (version->features & CURL_VERSION_ASYNCHDNS),"asynchronous DNS required");
    set(CURLOPT_NOSIGNAL, 1L);
    set(CURLOPT_TIMEOUT_MS, remaining_ms());
    set(CURLOPT_MAXFILESIZE_LARGE, static_cast<curl_off_t>(limit));
    set(CURLOPT_WRITEFUNCTION, receive);
    set(CURLOPT_WRITEDATA, &out);
    set(CURLOPT_HEADERFUNCTION, header);
    set(CURLOPT_HEADERDATA, &out);
    long status = 0;
    if (curl_easy_perform(c.get()) != CURLE_OK ||
        curl_easy_getinfo(c.get(), CURLINFO_RESPONSE_CODE, &status) != CURLE_OK ||
        status != 200 || out.yanked)
        throw std::runtime_error("download rejected");
    remaining_ms();
    return out.body;
}
} // namespace rn
