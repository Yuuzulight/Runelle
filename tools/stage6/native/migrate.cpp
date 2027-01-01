// Native counterpart of tools/stage6/migrate-v2.js. No parser, compiler or
// runtime is loaded. Source offsets are bytes and report columns count UTF-16.
#include <algorithm>
#include <cerrno>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <iterator>
#include <map>
#include <set>
#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>
#include <vector>
#ifndef _WIN32
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#if defined(__linux__) || defined(__APPLE__)
#include <sys/xattr.h>
#endif
#endif

namespace fs = std::filesystem;
using std::string;
using std::string_view;
using std::vector;
using std::runtime_error;

struct Review { string message, comment; };

// Keep this table in sync with R4_TO_R6_MAP and MANUAL_REVIEW_RULES.
// tests/native-migrate.py --parity probes every mapping in the JS reference.
static const std::map<string, string> renames = {
    {"r4_alloc", "r6_alloc"},
    {"r4_realloc", "r6_realloc"},
    {"r4_free", "r6_free"},
    {"r4_len", "r6_len"},
    {"r4_copy", "r6_copy"},
    {"r4_get8", "r6_get8"},
    {"r4_set8", "r6_set8"},
    {"r4_get32", "r6_get32"},
    {"r4_set32", "r6_set32"},
    {"r4_get", "r6_sget"},
    {"r4_put", "r6_sput"},
    {"r4_print_h", "r6_print_str"},
    {"r4_eprint_h", "r6_eprint_str"},
    {"r4_read", "r6_read_byte"},
    {"r4_write", "r6_write_byte"},
    {"r4_argc", "r6_argc"},
    {"r4_argv", "r6_argv"},
    {"r4_env", "r6_env"},
    {"r4_file_read", "r6_file_read"},
    {"r4_file_write", "r6_file_write"},
    {"r4_file_exists", "r6_file_exists"},
    {"r4_mkdir", "r6_mkdir"},
    {"r4_clock_ms", "r6_clock_ns"},
    {"r4_sleep_ms", "r6_sleep_ms"},
    {"r4_proc_run", "r6_spawn_wait"},
    {"r4_thread_spawn", "r6_thread_spawn"},
    {"r4_thread_join", "r6_thread_join"},
    {"r4_thread_cpu_count", "r6_cpu_count"},
    {"r4_thread_yield", "r6_yield"},
    {"r4_atomic_new", "r6_atomic_new"},
    {"r4_atomic_load", "r6_atomic_load"},
    {"r4_atomic_store", "r6_atomic_store"},
    {"r4_atomic_add", "r6_atomic_add"},
    {"r4_atomic_cas", "r6_atomic_cas"},
    {"r4_atomic_free", "r6_atomic_free"},
    {"r4_mutex_new", "r6_mutex_new"},
    {"r4_mutex_lock", "r6_mutex_lock"},
    {"r4_mutex_unlock", "r6_mutex_unlock"},
    {"r4_mutex_free", "r6_mutex_free"},
    {"r4_chan_new", "r6_chan_new"},
    {"r4_chan_send", "r6_chan_send"},
    {"r4_chan_recv", "r6_chan_recv"},
    {"r4_chan_close", "r6_chan_close"},
    {"r4_chan_free", "r6_chan_free"},
};

static const std::map<string, Review> reviews = {
    {"r4_get", {
        "r4_get -> r6_sget: Stage-4 fixed g_cells was removed; call r6_root_set(r6_alloc(...)) once at startup or migrate to Handle + r6_get64/tether.",
        "REVIEW(stage6): r4_get -> r6_sget; initialize state root with r6_root_set(r6_alloc(...)) or migrate to Handle/r6_get64/tether"}},
    {"r4_put", {
        "r4_put -> r6_sput: Stage-4 fixed g_cells was removed; call r6_root_set(r6_alloc(...)) once at startup or migrate to Handle + r6_set64/tether.",
        "REVIEW(stage6): r4_put -> r6_sput; initialize state root with r6_root_set(r6_alloc(...)) or migrate to Handle/r6_set64/tether"}},
    {"r4_clock_ms", {
        "r4_clock_ms -> r6_clock_ns: returns monotonic nanoseconds (u64) instead of milliseconds; divide by 1000000u64 if ms is required.",
        "REVIEW(stage6): r4_clock_ms -> r6_clock_ns returns nanoseconds (u64); divide by 1000000u64 for ms"}},
    {"r4_print_h", {
        "r4_print_h -> r6_print_str: appends a trailing newline; switch to r6_write_handle(h) if exact raw bytes without newline are expected.",
        "REVIEW(stage6): r4_print_h -> r6_print_str appends newline; use r6_write_handle for raw bytes"}},
    {"r4_eprint_h", {
        "r4_eprint_h -> r6_eprint_str: appends a trailing newline to stderr.",
        "REVIEW(stage6): r4_eprint_h -> r6_eprint_str appends newline to stderr"}},
    {"r4_proc_run", {
        "r4_proc_run -> r6_spawn_wait: takes a single NUL-delimited argv buffer Handle instead of Stage-4 argv arguments.",
        "REVIEW(stage6): r4_proc_run -> r6_spawn_wait expects NUL-delimited argv Handle"}},
    {"r4_str_lit", {
        "r4_str_lit has no r6_* counterpart: Stage-6 string literals (\"...\") are first-class str/String values natively.",
        "REVIEW(stage6): replace r4_str_lit with first-class Stage-6 string literal (\"...\")"}},
};

static Review unresolved(const string &name) {
    if (name.find("r4_f64_") == 0 || name.find("r4_f32_") == 0 ||
        name.find("r4_f16_") == 0 || name.find("r4_bf16_") == 0)
        return {name + ": Stage-6 has native unboxed f64/f32 scalars and v2f64/v4f32 SIMD; replace handle-boxed float calls with native arithmetic.",
                "REVIEW(stage6): replace handle-boxed " + name + " with native unboxed f64/f32 or v2f64/v4f32 SIMD"};
    if (name.find("r4_i64_") == 0 || name.find("r4_u64_") == 0)
        return {name + ": Stage-6 has native 64-bit i64/u64 scalars; replace handle-boxed 64-bit integer calls with native arithmetic.",
                "REVIEW(stage6): replace handle-boxed " + name + " with native i64/u64 arithmetic"};
    return {name + ": no direct 1:1 r6_* runtime symbol; review manually against runtime-stage6-vheap.c or stdlib/stage6/.",
            "REVIEW(stage6): " + name + " has no direct r6_* equivalent; review manually"};
}

struct Position { size_t line, col; };
struct Token {
    Position pos;
    size_t offset;
    string_view text;
    bool identifier;
};
struct Change { Position pos; string from, to, kind; };
struct Note { Position pos; string symbol, message; };
struct Report {
    string file;
    bool changed = false;
    vector<Change> changes;
    vector<Note> notes;
};

static bool letter(char c) {
    return ('A' <= c && c <= 'Z') || ('a' <= c && c <= 'z');
}
static bool digit(char c) { return c >= '0' && c <= '9'; }

// Reject malformed UTF-8 rather than introducing replacement characters on write.
static void advancePosition(string_view s, Position &p) {
    for (size_t i = 0; i < s.size();) {
        unsigned char c = s[i++];
        if (c == '\n') { ++p.line; p.col = 1; continue; }
        if (c < 128) { ++p.col; continue; }
        if (c < 0xc2 || c > 0xf4) throw runtime_error("Invalid UTF-8");
        unsigned n = c < 0xe0 ? 1 : c < 0xf0 ? 2 : 3;
        uint32_t value = c & (0x7fU >> (n + 1));
        for (unsigned j = 0; j < n; ++j) {
            if (i >= s.size() || (s[i] & 0xc0) != 0x80) throw runtime_error("Invalid UTF-8");
            value = (value << 6) | (s[i++] & 63);
        }
        if ((n == 2 && value < 0x800) || (n == 3 && value < 0x10000) ||
            (value >= 0xd800 && value <= 0xdfff) || value > 0x10ffff)
            throw runtime_error("Invalid UTF-8");
        p.col += n == 3 ? 2 : 1;
    }
}

// Keep code spans only. Gaps between them are copied verbatim. Never insert
// a review comment at a line start inside a comment or continued literal.
static vector<Token> lex(string_view s, std::set<size_t> &protectedLines) {
    vector<Token> tokens;
    Position pos{1, 1};
    for (size_t i = 0; i < s.size();) {
        size_t start = i;
        char ch = s[i++];
        auto peek = [&]() { return i < s.size() ? s[i] : '\0'; };
        bool code = false, identifier = false, literal = false;
        if (ch == ' ' || ch == '\t' || ch == '\n' || ch == '\r') {
            while (peek() == ' ' || peek() == '\t' || peek() == '\n' || peek() == '\r') ++i;
        } else if (ch == '/' && peek() == '/') {
            while (i < s.size() && peek() != '\n' && peek() != '\r') ++i;
        } else if (ch == '/' && peek() == '*') {
            auto end = s.find("*/", i + 1);
            i = end == s.npos ? s.size() : end + 2;
            literal = true;
        } else if (ch == '"' || ch == '\'') {
            literal = true;
            // Stage-6 double-quoted strings may contain raw newlines.
            while (i < s.size()) {
                if (ch == '\'' && (peek() == '\n' || peek() == '\r')) break;
                char c = s[i++];
                if (c == ch) break;
                if (c == '\\' && i < s.size()) ++i;
            }
            // A literal still interrupts adjacency, e.g. set "x" name =.
            code = true;
        } else {
            code = true;
            if (letter(ch) || ch == '_') {
                identifier = true;
                while (letter(peek()) || digit(peek()) || peek() == '_') ++i;
            } else if (digit(ch)) {
                while (digit(peek())) ++i;
                if (peek() == '.' && i + 1 < s.size() && digit(s[i+1])) ++i;
                while (letter(peek()) || digit(peek())) ++i;
            } else if (string_view("=-!<>").find(ch) != s.npos && peek() == '=') {
                ++i;
            } else if ((ch == '=' || ch == '-') && peek() == '>') {
                ++i;
            } else if ((ch == '<' || ch == '>') && peek() == ch) {
                ++i;
            } else if (static_cast<unsigned char>(ch) >= 128) {
                while (i < s.size() && (peek() & 0xc0) == 0x80) ++i;
            }
        }
        auto span = s.substr(start, i - start);
        if (code) tokens.push_back({pos, start, span, identifier});
        auto line = pos.line;
        advancePosition(span, pos);
        if (literal) while (line < pos.line) protectedLines.insert(++line);
    }
    return tokens;
}

static vector<string_view> lines(string_view s) {
    vector<string_view> out;
    for (;;) {
        auto n = s.find('\n');
        if (n == s.npos) { out.push_back(s); return out; }
        out.push_back(s.substr(0, n + 1));
        s.remove_prefix(n + 1);
    }
}

static string_view content(string_view line) {
    if (!line.empty() && line.back() == '\n') {
        line.remove_suffix(1);
        if (!line.empty() && line.back() == '\r') line.remove_suffix(1);
    }
    return line;
}

static string migrate(const string &source, Report &r, bool inlineNotes) {
    std::set<size_t> protectedLines;
    const auto tokens = lex(source, protectedLines);
    std::map<size_t, vector<string>> comments;
    string out;
    size_t cursor = 0;
    for (size_t i = 0; i < tokens.size(); ++i) {
        const Token &t = tokens[i];
        if (!t.identifier || (i && tokens[i-1].text == ".")) continue;
        auto replace = [&](string to, string kind) {
            out.append(source, cursor, t.offset - cursor);
            out += to;
            cursor = t.offset + t.text.size();
            r.changes.push_back({t.pos, string(t.text), to, kind});
        };
        if (t.text == "Int") {
            replace("i64", "type");
        } else if ((t.text == "aspect" || t.text == "set") &&
                   i + 2 < tokens.size() && tokens[i+1].identifier) {
            auto after = tokens[i+2].text;
            if (t.text == "aspect" && (after == "{" || after == "<" || after == "(")) {
                replace("element", "keyword");
            } else if (t.text == "set" && after == "=" && t.pos.line == tokens[i+1].pos.line) {
                replace("", "syntax");
                while (cursor < source.size() && (source[cursor] == ' ' || source[cursor] == '\t')) ++cursor;
                auto &edit = r.changes.back();
                edit.to = string(tokens[i+1].text) + " =";
                edit.from = "set " + edit.to;
            }
        } else if (t.text.substr(0, 3) == "r4_") {
            string symbol(t.text);
            auto rule = reviews.find(symbol);
            auto rename = renames.find(symbol);
            if (rename != renames.end()) {
                replace(rename->second, "runtime");
                if (rule == reviews.end()) continue;
            }
            Review review = rule != reviews.end() ? rule->second : unresolved(symbol);
            r.notes.push_back({t.pos, symbol, review.message});
            if (inlineNotes && !protectedLines.count(t.pos.line))
                comments[t.pos.line].push_back(review.comment);
        }
    }
    out.append(source, cursor);
    if (comments.empty()) return out;

    string annotated;
    string_view fallback = source.find("\r\n") == string::npos ? "\n" : "\r\n";
    std::set<string_view> preceding;
    size_t number = 0;
    for (auto line : lines(out)) {
        auto body = content(line);
        auto indent = body.substr(0, body.find_first_not_of(" \t"));
        auto eol = line.substr(body.size());
        auto notes = comments.find(++number);
        if (notes != comments.end()) {
            // A symbol without a replacement can survive a second migration.
            // Check the whole adjacent review block, including duplicate notes.
            for (const string &note : notes->second) {
                if (!preceding.insert(note).second) continue;
                annotated += indent;
                annotated += "// " + note;
                annotated += eol.empty() ? fallback : eol;
            }
        }
        auto trimmed = body.substr(indent.size());
        if (trimmed.find("// REVIEW(stage6): ") == 0) preceding.insert(trimmed.substr(3));
        else preceding.clear();
        annotated += line;
    }
    return annotated;
}

static vector<fs::path> collect(const vector<fs::path> &targets) {
    static const std::set<string> ignored{".git", "node_modules", ".runelle-cache", ".runelle", "target"};
    vector<fs::path> files;
    std::set<fs::path> visited;
    auto walk = [&](auto &recurse, const fs::path &p) -> void {
        if (!visited.insert(p).second) return;
        const auto status = fs::symlink_status(p);
        if (fs::is_regular_file(status)) {
            files.push_back(p);
        } else if (fs::is_directory(status)) {
            vector<fs::path> children;
            for (const auto &entry : fs::directory_iterator(p)) {
                const auto &path = entry.path();
                if (ignored.count(path.filename().string()) || entry.is_symlink()) continue;
                if (entry.is_directory() || (entry.is_regular_file() && path.extension() == ".runelle"))
                    children.push_back(path);
            }
            // Reproducible regardless of the host locale.
            std::sort(children.begin(), children.end());
            for (const auto &child : children) recurse(recurse, child);
        } else {
            throw runtime_error("Expected a regular file or directory: " + p.string());
        }
    };
    for (const auto &target : targets) {
        auto absolute = fs::absolute(target);
        fs::path prefix;
        for (const auto &part : absolute) {
            prefix /= part;
            if (fs::is_symlink(fs::symlink_status(prefix)))
                throw runtime_error("Refusing symbolic link: " + prefix.string());
        }
        walk(walk, absolute.lexically_normal());
    }
    return files;
}

struct Source {
    fs::path path;
    string before, after;
#ifndef _WIN32
    struct stat info{};
#endif
};

#ifndef _WIN32
class Fd {
public:
    int fd;
    explicit Fd(int n) : fd(n) {}
    Fd(const Fd &) = delete;
    Fd &operator=(const Fd &) = delete;
    ~Fd() { if (fd >= 0) close(fd); }
    void finish() {
        int old = fd;
        fd = -1;
        if (close(old)) throw runtime_error("Close failed");
    }
};

static bool same(const struct stat &a, const struct stat &b) {
    return a.st_dev == b.st_dev && a.st_ino == b.st_ino && a.st_size == b.st_size &&
           a.st_mode == b.st_mode && a.st_uid == b.st_uid && a.st_gid == b.st_gid &&
           a.st_nlink == b.st_nlink && a.st_ctime == b.st_ctime &&
#ifdef __APPLE__
           a.st_ctimespec.tv_nsec == b.st_ctimespec.tv_nsec;
#else
           a.st_ctim.tv_nsec == b.st_ctim.tv_nsec;
#endif
}

static string snapshot(int dir, const fs::path &name, struct stat &info, bool writing = false) {
    Fd file(openat(dir, name.c_str(), O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC));
    if (file.fd < 0 || fstat(file.fd, &info) || !S_ISREG(info.st_mode))
        throw runtime_error("Cannot read regular file: " + name.string());
    if (writing) {
        // Never silently discard a POSIX ACL or extended file attributes.
#ifdef __linux__
        if (flistxattr(file.fd, nullptr, 0) != 0)
            throw runtime_error("Cannot preserve extended attributes: " + name.string());
#elif defined(__APPLE__)
        if (flistxattr(file.fd, nullptr, 0, 0) != 0)
            throw runtime_error("Cannot preserve extended attributes: " + name.string());
#endif
    }
    string bytes;
    char block[16384];
    for (;;) {
        ssize_t n = read(file.fd, block, sizeof block);
        if (n < 0 && errno == EINTR) continue;
        if (n < 0) throw runtime_error("Read failed: " + name.string());
        if (!n) break;
        bytes.append(block, size_t(n));
    }
    struct stat end{};
    if (fstat(file.fd, &end) || !same(info, end))
        throw runtime_error("Changed while reading: " + name.string());
    return bytes;
}

static Source readSource(const fs::path &path, bool writing) {
    Source s;
    s.path = path;
    s.before = snapshot(AT_FDCWD, path, s.info, writing);
    if (writing && (s.info.st_uid != geteuid() || s.info.st_nlink != 1 || (s.info.st_mode & 07000)))
        throw runtime_error("Unsafe replacement: " + path.string());
    return s;
}

static void replaceFile(const Source &s) {
    Fd dir(open(s.path.parent_path().c_str(), O_DIRECTORY | O_RDONLY | O_CLOEXEC | O_NOFOLLOW));
    if (dir.fd < 0) throw runtime_error("Cannot open parent directory: " + s.path.string());
    auto name = s.path.filename();
    string temp;
    Fd output(-1);
    for (int i = 0; i < 100; ++i) {
        temp = ".migrate-v2-" + std::to_string(getpid()) + "-" + std::to_string(i) + ".tmp";
        output.fd = openat(dir.fd, temp.c_str(), O_EXCL | O_CREAT | O_WRONLY | O_CLOEXEC, 0600);
        if (output.fd >= 0 || errno != EEXIST) break;
    }
    if (output.fd < 0) throw runtime_error("Cannot create migration file: " + s.path.string());
    try {
        size_t at = 0;
        while (at < s.after.size()) {
            ssize_t n = write(output.fd, s.after.data() + at, s.after.size() - at);
            if (n < 0 && errno == EINTR) continue;
            if (n <= 0) throw runtime_error("Write failed: " + s.path.string());
            at += size_t(n);
        }
        struct stat tmp{};
        if (fstat(output.fd, &tmp) ||
            (tmp.st_gid != s.info.st_gid && fchown(output.fd, uid_t(-1), s.info.st_gid)) ||
            fchmod(output.fd, s.info.st_mode & 0777) || fsync(output.fd))
            throw runtime_error("Cannot prepare replacement: " + s.path.string());
        output.finish();
        // Detect intervening changes before the atomic rename. POSIX rename
        // itself has no compare-and-swap, so callers must exclude other writers.
        struct stat latest{};
        if (snapshot(dir.fd, name, latest) != s.before || !same(s.info, latest))
            throw runtime_error("File changed during migration: " + s.path.string());
        if (renameat(dir.fd, temp.c_str(), dir.fd, name.c_str()))
            throw runtime_error("Cannot replace: " + s.path.string());
    } catch (...) {
        unlinkat(dir.fd, temp.c_str(), 0);
        throw;
    }
}
#else
static Source readSource(const fs::path &path, bool writing) {
    if (writing) throw runtime_error("--write is currently supported only on POSIX");
    std::ifstream file(path, std::ios::binary);
    file.exceptions(std::ios::badbit);
    if (!file) throw runtime_error("Cannot read: " + path.string());
    return {path, string(std::istreambuf_iterator<char>(file), {}), {}};
}
static void replaceFile(const Source &) { throw runtime_error("Unsupported write"); }
#endif

static void diff(const string &file, const Source &s) {
    const auto old = lines(s.before), next = lines(s.after);
    std::cout << "--- a/" << file << "\n+++ b/" << file << '\n';
    for (size_t i = 0; i < std::max(old.size(), next.size()); ++i) {
        if (i < old.size() && i < next.size() && content(old[i]) == content(next[i])) continue;
        std::cout << "@@ -" << i+1 << " +" << i+1 << " @@\n";
        if (i < old.size()) std::cout << "-" << content(old[i]) << '\n';
        if (i < next.size()) std::cout << "+" << content(next[i]) << '\n';
    }
}

static string quote(const string &s) {
    string out = "\"";
    const char *hex = "0123456789abcdef";
    for (unsigned char c : s) {
        switch (c) {
            case '"': out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\n': out += "\\n"; break;
            case '\r': out += "\\r"; break;
            case '\t': out += "\\t"; break;
            case '\b': out += "\\b"; break;
            case '\f': out += "\\f"; break;
            default:
                if (c < 32) {
                    out += "\\u00";
                    out += hex[c >> 4];
                    out += hex[c & 15];
                } else out += char(c);
        }
    }
    return out + '"';
}

static void jsonReport(const Report &r) {
    auto &o = std::cout;
    o << "    {\n      \"file\": " << quote(r.file)
      << ",\n      \"changed\": " << r.changed
      << ",\n      \"changeCount\": " << r.changes.size()
      << ",\n      \"changes\": [";
    for (const auto &c : r.changes) {
        if (&c != &r.changes.front()) o << ',';
        o << "\n        {\n          \"line\": " << c.pos.line
          << ",\n          \"col\": " << c.pos.col
          << ",\n          \"from\": " << quote(c.from)
          << ",\n          \"to\": " << quote(c.to)
          << ",\n          \"kind\": " << quote(c.kind) << "\n        }";
    }
    if (!r.changes.empty()) o << "\n      ";
    o << "],\n      \"reviewNotes\": [";
    for (const auto &n : r.notes) {
        if (&n != &r.notes.front()) o << ',';
        o << "\n        {\n          \"file\": " << quote(r.file)
          << ",\n          \"line\": " << n.pos.line
          << ",\n          \"col\": " << n.pos.col
          << ",\n          \"symbol\": " << quote(n.symbol)
          << ",\n          \"message\": " << quote(n.message) << "\n        }";
    }
    if (!r.notes.empty()) o << "\n      ";
    o << "]\n    }";
}

static const char *usage = R"(Usage: runelle2-migrate [options] <file-or-dir> [...]

Options:
  --to-stage6           Target Runelle 2.0 / Stage-6 migration (default)
  --dry-run             Show planned changes and manual review notes without writing (default)
  --check               Exit 1 if any file needs Stage-6 migration, 0 if already migrated
  --write, -w           Rewrite migrated files in place atomically (POSIX)
  --json                Emit structured JSON report
  --no-review-comments  Omit inline // REVIEW(stage6): comments (still reports notes)
  -h, --help            Show this help message
)";

int main(int argc, char **argv) try {
    string mode;
    bool json = false, inlineNotes = true;
    vector<fs::path> targets;
    for (int i = 1; i < argc; ++i) {
        string a = argv[i];
        if (a == "--help" || a == "-h") { std::cout << usage; return 0; }
        if (a == "--to-stage6") continue;
        if (a == "--json") { json = true; continue; }
        if (a == "--no-review-comments") { inlineNotes = false; continue; }
        if (a == "-w") a = "--write";
        if (a == "--dry-run" || a == "--check" || a == "--write") {
            if (!mode.empty() && mode != a.substr(2)) {
                string others = a == "--check" ? "--dry-run or --write" :
                                a == "--dry-run" ? "--check or --write" : "--dry-run or --check";
                throw runtime_error("cannot combine " + a + " with " + others);
            }
            mode = a.substr(2);
        } else if (a.find('-') == 0) {
            throw runtime_error("unknown option '" + a + "'");
        } else targets.emplace_back(a);
    }
    if (targets.empty()) { std::cerr << usage; return 2; }
    if (mode.empty()) mode = "dry-run";
    const bool writing = mode == "write";
    size_t changes = 0, notes = 0;
    bool changed = false;
    vector<Source> sources;
    vector<Report> reports;
    for (const auto &file : collect(targets)) {
        auto s = readSource(file, writing);
        Report r;
        r.file = file.lexically_relative(fs::current_path()).generic_string();
        Position pos{1,1};
        advancePosition(r.file, pos);
        s.after = migrate(s.before, r, inlineNotes);
        r.changed = s.before != s.after;
        changed |= r.changed;
        changes += r.changes.size();
        notes += r.notes.size();
        sources.push_back(std::move(s));
        reports.push_back(std::move(r));
    }
    // Complete all input checks before replacing the first file.
    if (writing) {
        for (const auto &s : sources) if (s.before != s.after) replaceFile(s);
    }
    bool ok = mode != "check" || !changed;
    if (json) {
        std::cout << std::boolalpha << "{\n  \"ok\": " << ok
                  << ",\n  \"mode\": " << quote(mode)
                  << ",\n  \"changed\": " << changed
                  << ",\n  \"totalChanges\": " << changes
                  << ",\n  \"totalReviewNotes\": " << notes << ",\n  \"files\": [";
        for (size_t i = 0; i < reports.size(); ++i) {
            std::cout << (i ? ",\n" : "\n");
            jsonReport(reports[i]);
        }
        if (!reports.empty()) std::cout << "\n  ";
        std::cout << "]\n}\n";
    } else {
        for (size_t i = 0; i < reports.size(); ++i) {
            auto &r = reports[i];
            const char *tag = !r.changed ? "OK" : writing ? "MIGRATED" : "WOULD MIGRATE";
            std::cout << tag << " " << r.file << " (" << r.changes.size() << " changes, "
                      << r.notes.size() << " review notes)\n";
            if (mode == "dry-run" && r.changed) diff(r.file, sources[i]);
            for (const auto &n : r.notes)
                std::cerr << "REVIEW " << r.file << ":" << n.pos.line << ":" << n.pos.col
                          << " [" << n.symbol << "] " << n.message << '\n';
        }
    }
    return ok ? 0 : 1;
} catch (const std::exception &e) {
    std::cerr << "Error: " << e.what() << '\n';
    return 2;
}
