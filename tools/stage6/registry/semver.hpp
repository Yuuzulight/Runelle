#pragma once

#include <array>
#include <stdexcept>
#include <string>
#include <string_view>

namespace rn {
namespace semver_detail {
using view = std::string_view;

struct version {
    std::array<view, 3> core;
    view pre;
};

inline bool digits(view s) {
    return !s.empty() && s.find_first_not_of("0123456789") == view::npos;
}

// Consume one identifier, leaving the suffix after the first dot.
inline view next(view& s) {
    const auto dot = s.find('.');
    const auto part = s.substr(0, dot);
    s.remove_prefix(dot == view::npos ? s.size() : dot + 1);
    return part;
}

inline bool identifiers(view s, bool prerelease) {
    if (s.empty() || s.back() == '.') return false;
    while (!s.empty()) {
        const auto id = next(s);
        if (id.empty() || id.find_first_not_of(
            "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-") != view::npos)
            return false;
        if (prerelease && id.size() > 1 && id.front() == '0' && digits(id)) return false;
    }
    return true;
}

// Views borrow the input for the duration of a public API call only.
inline bool parse(view s, version& out) {
    if (s.empty() || s.size() > 128) return false;
    const auto plus = s.find('+');
    if (plus != view::npos) {
        if (!identifiers(s.substr(plus + 1), false)) return false;
        s = s.substr(0, plus);
    }
    const auto dash = s.find('-');
    out.pre = {};
    if (dash != view::npos) {
        out.pre = s.substr(dash + 1);
        if (!identifiers(out.pre, true)) return false;
        s = s.substr(0, dash);
    }
    if (s.empty() || s.back() == '.') return false;
    for (auto& n : out.core) {
        n = next(s);
        if (!digits(n) || (n.size() > 1 && n.front() == '0')) return false;
    }
    return s.empty();
}

// Canonical unsigned decimals compare by digit count, then by ASCII bytes.
// This works for the full registry length limit without machine-integer casts.
inline int compare_id(view a, view b) {
    const bool an = digits(a), bn = digits(b);
    if (an != bn) return an ? -1 : 1;
    if (an && a.size() != b.size()) return a.size() < b.size() ? -1 : 1;
    return a < b ? -1 : a > b ? 1 : 0;
}

inline int compare(version a, version b) {
    for (std::size_t n = 0; n < a.core.size(); ++n)
        if (int order = compare_id(a.core[n], b.core[n])) return order;
    if (a.pre.empty() != b.pre.empty()) return a.pre.empty() ? 1 : -1;
    while (!a.pre.empty() && !b.pre.empty())
        if (int order = compare_id(next(a.pre), next(b.pre))) return order;
    return a.pre.empty() ? (b.pre.empty() ? 0 : -1) : 1;
}
} // namespace semver_detail

inline bool valid_version(const std::string& text) {
    semver_detail::version v;
    return semver_detail::parse(text, v);
}

// Precedence ignores build metadata. Keep full versions and hashes in locks.
inline int compare_versions(const std::string& a, const std::string& b) {
    semver_detail::version x, y;
    if (!semver_detail::parse(a, x) || !semver_detail::parse(b, y))
        throw std::invalid_argument("invalid registry version");
    return semver_detail::compare(x, y);
}

inline bool matches(const std::string& text, const std::string& constraint) {
    semver_detail::version v, base;
    if (!semver_detail::parse(text, v) || constraint.empty()) return false;
    if (constraint == "*") return v.pre.empty();
    std::string_view spec(constraint);
    const char op = spec.front();
    if (op == '^' || op == '~' || op == '=') spec.remove_prefix(1);
    if (!semver_detail::parse(spec, base)) return false;
    // Prereleases require an explicit prerelease lower bound on the same core.
    if (!v.pre.empty() && (base.pre.empty() || v.core != base.core)) return false;
    const int order = semver_detail::compare(v, base);
    if (op != '^' && op != '~') return order == 0;
    if (order < 0 || v.core[0] != base.core[0]) return false;
    // Compare the fixed prefix rather than incrementing a possibly huge bound.
    if (op == '^' && base.core[0] != "0") return true;
    if (v.core[1] != base.core[1]) return false;
    return op == '~' || base.core[1] != "0" || v.core[2] == base.core[2];
}
} // namespace rn
