#pragma once

#include "semver.hpp"
#include <algorithm>
#include <functional>
#include <map>
#include <set>
#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace rn {
using Deps = std::map<std::string, std::string>;

namespace solver_detail {
using std::string;
using std::vector;
using Versions = std::function<vector<string>(const string&)>;
using Requirements = std::function<Deps(const string&, const string&)>;

constexpr std::size_t max_packages = 64;
constexpr int max_depth = 32;

// Keep resolution independent of transport, OpenSSL and host filesystem rules.
// Graph names become both package directories and publisher key filenames.
inline string name_key(const string& name) {
    string key = name;
    for (char& c : key)
        if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
    return key;
}

inline bool portable_name(const string& name) {
    if (name.empty() || name.size() > 64 || name.front() == '-' || name.front() == '_')
        return false;
    if (name.find_first_not_of("0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ-_")
        != string::npos) return false;
    const auto key = name_key(name);
    if (key == "con" || key == "prn" || key == "aux" || key == "nul") return false;
    return !(key.size() == 4 && key.back() >= '0' && key.back() <= '9' &&
             (key.compare(0, 3, "com") == 0 || key.compare(0, 3, "lpt") == 0));
}

inline std::string_view trim(std::string_view s) {
    const auto first = s.find_first_not_of(" \t");
    if (first == std::string_view::npos) return {};
    return s.substr(first, s.find_last_not_of(" \t") - first + 1);
}

inline void validate(const string& name, const string& range) {
    if (!portable_name(name)) throw std::runtime_error("invalid dependency name");
    if (range == "*") return;
    if (range.empty() || range.size() > 129 ||
        !valid_version(range.substr(range.front() == '=' || range.front() == '^' || range.front() == '~')))
        throw std::runtime_error("invalid dependency range");
}
} // namespace solver_detail

// Fields unrelated to registry resolution stay with the existing package reader.
inline Deps dependencies(const std::string& manifest) {
    using std::string_view;
    if (manifest.size() > 65536) throw std::runtime_error("runelle.pkg too large");
    Deps result;
    std::set<std::string> spellings;
    string_view remaining = manifest;
    constexpr string_view keyword = "registry_dep";
    while (!remaining.empty()) {
        const auto end = remaining.find('\n');
        auto line = remaining.substr(0, end);
        remaining.remove_prefix(end == string_view::npos ? remaining.size() : end + 1);
        if (!line.empty() && line.back() == '\r') line.remove_suffix(1);
        for (unsigned char c : line)
            if (c != '\t' && (c < 32 || c > 126))
                throw std::runtime_error("invalid runelle.pkg text");
        line = solver_detail::trim(line);
        if (line.substr(0, keyword.size()) != keyword) continue;
        line.remove_prefix(keyword.size());
        if (line.empty() || (line.front() != ' ' && line.front() != '\t'))
            throw std::runtime_error("malformed registry_dep");
        line = solver_detail::trim(line);
        const auto sep = line.find_first_of(" \t");
        if (sep == string_view::npos) throw std::runtime_error("malformed registry_dep");
        std::string name(line.substr(0, sep)), range(solver_detail::trim(line.substr(sep)));
        solver_detail::validate(name, range);
        if (!spellings.insert(solver_detail::name_key(name)).second)
            throw std::runtime_error("duplicate registry_dep");
        result.emplace(name, range);
        if (result.size() >= solver_detail::max_packages)
            throw std::runtime_error("too many direct dependencies");
    }
    return result;
}

namespace solver_detail {
class Search {
    const Versions& versions;
    const Requirements& requirements;
    std::map<string, vector<string>> catalogs;
    std::map<std::pair<string, string>, Deps> manifests;
    Deps chosen;
    std::set<string> spellings;
    std::size_t attempts = 0, inspections = 0;

    // A provider exception is fatal. Only an authenticated empty list means
    // no eligible version (for example after filtering below a rollback floor).
    const vector<string>& catalog(const string& name) {
        auto [it, fresh] = catalogs.try_emplace(name);
        auto& rows = it->second;
        if (fresh) {
            if (!spellings.insert(name_key(name)).second)
                throw std::runtime_error("ambiguous dependency name");
            if (spellings.size() > max_packages)
                throw std::runtime_error("registry package limit");
            rows = versions(name);
            if (rows.size() > 512) throw std::runtime_error("too many registry versions");
            for (const auto& v : rows)
                if (!valid_version(v)) throw std::runtime_error("invalid registry version");
            std::sort(rows.begin(), rows.end(), [](const auto& a, const auto& b) {
                return compare_versions(a, b) > 0;
            });
            for (std::size_t i = 1; i < rows.size(); ++i)
                if (compare_versions(rows[i-1], rows[i]) == 0)
                    throw std::runtime_error("ambiguous registry version");
        }
        return rows;
    }

    const Deps& edges(const string& name) {
        const auto& v = chosen.at(name);
        auto [it, fresh] = manifests.try_emplace(std::make_pair(name, v));
        if (fresh) {
            it->second = requirements(name, v);
            if (it->second.size() >= max_packages)
                throw std::runtime_error("too many direct dependencies");
            for (const auto& [child, spec] : it->second) validate(child, spec);
        }
        return it->second;
    }

    // Heights, not a single visited flag: shared subgraphs reached by a
    // longer second path still count against the depth budget. -1 is active.
    int height(const string& name, std::map<string, int>& heights) {
        if (!chosen.count(name)) return 0;
        auto [it, fresh] = heights.emplace(name, -1);
        if (!fresh) return it->second;
        int longest = 0;
        for (const auto& edge : edges(name)) {
            int child = height(edge.first, heights);
            if (child < 0 || child >= max_depth) return -1;
            longest = (std::max)(longest, child + 1);
        }
        return it->second = longest;
    }

    // A failure reports assignments which cannot all stay fixed. For structural
    // failures be conservative, since any earlier choice might remove a path.
    using Conflict = std::set<string>;
    bool structural_failure(Conflict& conflict) const {
        for (const auto& item : chosen) conflict.insert(item.first);
        return false;
    }

    bool search(const string& root, const string& range, Conflict& conflict) {
        std::map<string, int> heights;
        if (height(root, heights) < 0) return structural_failure(conflict);

        // Rebuild constraints from this branch only. Dropping a candidate
        // immediately discards all of its edges, including conflicting pins.
        std::map<string, vector<const string*>> pending;
        std::map<string, Conflict> parents;
        if (chosen.empty()) pending[root].push_back(&range);
        for (const auto& item : chosen) {
            for (const auto& [child, spec] : edges(item.first)) {
                auto found = chosen.find(child);
                if (found != chosen.end()) {
                    if (!matches(found->second, spec)) {
                        conflict = {item.first, child};
                        return false;
                    }
                } else {
                    parents[child].insert(item.first);
                    pending[child].push_back(&spec);
                    if (pending.size() + chosen.size() > max_packages) return structural_failure(conflict);
                }
            }
        }
        if (pending.empty()) return true;

        // Fewest choices first, package name as the stable tie-break.
        string next;
        vector<const string*> best;
        for (const auto& [name, specs] : pending) {
            vector<const string*> candidates;
            for (const auto& v : catalog(name)) {
                if (++inspections > 2097152) throw std::runtime_error("registry inspection limit");
                if (std::all_of(specs.begin(), specs.end(),
                    [&](const string* spec) { return matches(v, *spec); }))
                    candidates.push_back(&v);
            }
            if (candidates.empty()) {
                conflict = parents[name];
                return false;
            }
            if (next.empty() || candidates.size() < best.size()) {
                next = name;
                best = std::move(candidates);
            }
        }
        // Parents constrain the available versions. If every candidate fails,
        // changing any one parent or a cause from a failed branch could help.
        conflict = parents[next];
        for (const auto* v : best) {
            if (++attempts > 4096) throw std::runtime_error("registry search limit");
            chosen.emplace(next, *v);
            Conflict causes;
            if (search(root, range, causes)) return true;
            chosen.erase(next);
            if (!causes.erase(next)) {
                // Changing this unrelated sibling cannot repair the conflict.
                conflict = std::move(causes);
                return false;
            }
            conflict.insert(causes.begin(), causes.end());
        }
        return false;
    }

public:
    Search(const Versions& list, const Requirements& read)
        : versions(list), requirements(read) {}

    Deps run(const string& root, const string& range) {
        validate(root, range);
        Conflict conflict;
        if (!search(root, range, conflict)) throw std::runtime_error("no compatible acyclic registry graph");
        return chosen;
    }
};
} // namespace solver_detail

inline Deps solve(const std::string& name, const std::string& range,
                  const std::function<std::vector<std::string>(const std::string&)>& versions,
                  const std::function<Deps(const std::string&, const std::string&)>& deps) {
    return solver_detail::Search(versions, deps).run(name, range);
}
} // namespace rn
