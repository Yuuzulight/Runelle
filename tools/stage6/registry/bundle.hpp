#pragma once

#include "semver.hpp"
#include <openssl/evp.h>
#include <map>
#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace rn {
inline std::string sha256(const std::string& bytes) {
    unsigned char digest[32];
    size_t size = 0;
    if (EVP_Q_digest(nullptr, "SHA256", nullptr, bytes.data(), bytes.size(), digest, &size) != 1 ||
        size != sizeof digest)
        throw std::runtime_error("SHA-256 unavailable");
    constexpr char hex[] = "0123456789abcdef";
    std::string result;
    result.reserve(64);
    for (unsigned char byte : digest) {
        result += hex[byte >> 4];
        result += hex[byte & 15];
    }
    return result;
}

namespace bundle_v1 {
using std::runtime_error;
using std::string;
using std::string_view;
constexpr size_t max_bytes = 16 * 1024 * 1024;

// Accept only the compact output of createBundle. Every permitted field value
// has an ASCII alphabet requiring no JSON escapes. No ignored or duplicate keys.
struct Reader {
    string_view rest;

    void take(string_view literal) {
        if (rest.substr(0, literal.size()) != literal)
            throw runtime_error("noncanonical bundle structure");
        rest.remove_prefix(literal.size());
    }

    string_view field(size_t limit) {
        const auto end = rest.substr(0, limit + 1).find('"');
        if (end == string_view::npos) throw runtime_error("invalid bundle field length");
        const auto value = rest.substr(0, end);
        rest.remove_prefix(end + 1);
        return value;
    }
};

inline bool alnum(char c) {
    return ('a' <= c && c <= 'z') || ('A' <= c && c <= 'Z') || ('0' <= c && c <= '9');
}

inline bool valid_name(string_view name) {
    if (name.empty() || name.size() > 64 || !alnum(name.front())) return false;
    for (char c : name)
        if (!alnum(c) && c != '-' && c != '_') return false;
    return true;
}

inline bool reserved(string_view part) {
    if (part == ".git" || part == "node_modules" || part == "target") return true;
    const auto stem = part.substr(0, part.find('.'));
    return stem == "con" || stem == "nul" || stem == "prn" || stem == "aux" ||
           (stem.size() == 4 && (stem.substr(0, 3) == "com" || stem.substr(0, 3) == "lpt") &&
            stem[3] >= '0' && stem[3] <= '9');
}

// Retain spelling and kind for every prefix, so A/b and a/c cannot name
// different directories on one machine and a shared directory on another.
class Paths {
    std::map<string, std::pair<string, bool>> seen;
public:
    void add(const string& path) {
        string key;
        size_t start = 0;
        size_t depth = 0;
        for (size_t n = 0; n <= path.size(); ++n) {
            const bool dir = n < path.size();
            if (dir && path[n] != '/') {
                char c = path[n];
                if (!alnum(c) && c != '-' && c != '_' && c != '.')
                    throw runtime_error("unsafe bundle path character");
                key += ('A' <= c && c <= 'Z') ? char(c - 'A' + 'a') : c;
                continue;
            }
            const auto part = string_view(key).substr(start);
            if (++depth > 32 || part.empty() || part.size() > 255 ||
                part.back() == '.' || reserved(part))
                throw runtime_error("unsafe bundle path component");
            const auto entry = std::make_pair(path.substr(0, n), dir);
            auto [pos, inserted] = seen.emplace(key, entry);
            if (!inserted && (!dir || pos->second != entry))
                throw runtime_error("bundle path alias or file/directory conflict");
            key += '/';
            start = n + 1;
        }
    }
};

// The enclosing wire limit keeps EVP's length arguments within int range.
// Re-encoding also rejects nonzero pad bits, whitespace and misplaced padding.
inline string unpack(string_view input) {
    if (input.empty()) return {};
    if (input.size() > max_bytes || input.size() % 4 != 0)
        throw runtime_error("invalid bundle base64 length");
    string bytes(3 * (input.size() / 4), '\0');
    const int n = EVP_DecodeBlock(reinterpret_cast<unsigned char*>(bytes.data()),
                                  reinterpret_cast<const unsigned char*>(input.data()),
                                  static_cast<int>(input.size()));
    if (n != static_cast<int>(bytes.size())) throw runtime_error("invalid bundle base64");
    const size_t pad = (input.back() == '=') + (input[input.size() - 2] == '=');
    bytes.resize(bytes.size() - pad);
    string canonical(input.size() + 1, '\0');
    const int written = EVP_EncodeBlock(reinterpret_cast<unsigned char*>(canonical.data()),
                                        reinterpret_cast<const unsigned char*>(bytes.data()),
                                        static_cast<int>(bytes.size()));
    if (written != static_cast<int>(input.size()) || string_view(canonical.data(), written) != input)
        throw runtime_error("noncanonical bundle base64");
    return bytes;
}

inline string_view trim(string_view text) {
    const auto start = text.find_first_not_of(" \t");
    if (start == string_view::npos) return {};
    return text.substr(start, text.find_last_not_of(" \t") - start + 1);
}

inline void check_manifest(string_view text, string_view name, string_view version) {
    bool saw_name = false, saw_version = false;
    while (!text.empty()) {
        const auto end = text.find('\n');
        auto line = text.substr(0, end);
        text.remove_prefix(end == string_view::npos ? text.size() : end + 1);
        if (!line.empty() && line.back() == '\r') line.remove_suffix(1);
        for (unsigned char c : line)
            if (c != '\t' && (c < 32 || c > 126))
                throw runtime_error("invalid runelle.pkg text");
        const auto eq = line.find('=');
        if (eq == string_view::npos) continue;
        const auto key = trim(line.substr(0, eq));
        const auto value = trim(line.substr(eq + 1));
        if (key == "name") {
            if (saw_name || value != name) throw runtime_error("invalid runelle.pkg name");
            saw_name = true;
        } else if (key == "version") {
            if (saw_version || value != version) throw runtime_error("invalid runelle.pkg version");
            saw_version = true;
        }
    }
}
} // namespace bundle_v1

inline std::vector<std::pair<std::string, std::string>> decode_bundle(
        const std::string& bytes, const std::string& name, const std::string& version) {
    using namespace bundle_v1;
    if (bytes.size() > bundle_v1::max_bytes || !bundle_v1::valid_name(name) || version.size() > 128 || !valid_version(version))
        throw runtime_error("invalid bundle size or identity");
    Reader r{bytes};
    r.take(R"({"format":"runelle-bundle/v1","name":")");
    if (r.field(64) != name) throw runtime_error("bundle name mismatch");
    r.take(R"(,"version":")");
    if (r.field(128) != version) throw runtime_error("bundle version mismatch");
    r.take(R"(,"files":[)");
    Paths paths;
    bool manifest = false;
    std::vector<std::pair<string, string>> files;
    for (;;) {
        if (files.size() == 1024) throw runtime_error("too many bundle entries");
        r.take(R"({"path":")");
        string path(r.field(512));
        if (!files.empty() && path <= files.back().first) throw runtime_error("unsorted bundle entries");
        paths.add(path);
        r.take(R"(,"sha256":")");
        const auto hash = r.field(64);
        r.take(R"(,"contentBase64":")");
        auto content = unpack(r.field(bundle_v1::max_bytes));
        r.take("}");
        if (sha256(content) != hash) throw runtime_error("bundle file hash mismatch");
        if (path == "runelle.pkg") {
            check_manifest(content, name, version);
            manifest = true;
        }
        files.emplace_back(std::move(path), std::move(content));
        if (r.rest == "]}") break;
        r.take(",");
    }
    if (!manifest) throw runtime_error("bundle missing runelle.pkg");
    return files;
}
} // namespace rn
