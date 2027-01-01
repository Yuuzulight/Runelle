// Native runelle2-graph. The v1 graph.json and --json formats mirror build-graph.js.
// This driver builds trusted local projects. It never evaluates manifest strings
// as shell commands and only selects tools from CLI flags, environment or its bin.
#include "json.hpp"
#include <algorithm>
#include <array>
#include <cerrno>
#include <chrono>
#include <csignal>
#include <cstdint>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <map>
#include <set>
#include <sstream>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#else
#ifdef __APPLE__
#include <mach-o/dyld.h>
#endif
#include <fcntl.h>
#include <sys/file.h>
#include <sys/wait.h>
#include <unistd.h>
#endif

namespace fs = std::filesystem;
using namespace std;
using Args = vector<string>;

namespace {
[[noreturn]] void fail(const string &reason) { throw runtime_error(reason); }

#if defined(_WIN32) && defined(_M_X64)
constexpr auto hostTarget = "win64-coff";
#elif defined(__APPLE__) && defined(__aarch64__)
constexpr auto hostTarget = "arm64-macho";
#elif defined(__linux__) && defined(__aarch64__)
constexpr auto hostTarget = "arm64-elf";
#elif defined(__linux__) && defined(__x86_64__)
constexpr auto hostTarget = "x64-elf";
#else
#error Unsupported Stage-6 graph host
#endif

fs::path binDir() {
#ifdef _WIN32
    wstring path(32768, L'\0');
    DWORD n = GetModuleFileNameW(nullptr, path.data(), DWORD(path.size()));
    if (!n || n >= path.size()) fail("Cannot locate executable");
    path.resize(n);
    return fs::path(path).parent_path();
#elif defined(__APPLE__)
    uint32_t size = 0;
    _NSGetExecutablePath(nullptr, &size);
    string path(size, '\0');
    if (!size || _NSGetExecutablePath(path.data(), &size)) fail("Cannot locate executable");
    return fs::canonical(path.c_str()).parent_path();
#else
    return fs::read_symlink("/proc/self/exe").parent_path();
#endif
}

bool executable(const string &file) {
#ifdef _WIN32
    return fs::is_regular_file(fs::u8path(file));
#else
    return fs::is_regular_file(file) && access(file.c_str(), X_OK) == 0;
#endif
}

string env(const char *name, string fallback = {}) {
#ifdef _WIN32
    auto value = _wgetenv(fs::u8path(name).c_str());
    return value && *value ? fs::path(value).u8string() : fallback;
#else
    auto value = getenv(name);
    return value && *value ? value : fallback;
#endif
}
string absolutePath(const string &s) {
    if (s.empty() || s.find('\0') != string::npos) fail("Expected a nonempty path");
    return fs::absolute(fs::u8path(s)).lexically_normal().u8string();
}
string readFile(const string &path) {
    if (!fs::is_regular_file(fs::u8path(path))) fail("Missing or non-regular file: " + path);
    ifstream file(fs::u8path(path), ios::binary);
    if (!file) fail("Cannot open " + path);
    file.exceptions(ios::badbit);
    return string(istreambuf_iterator<char>(file), {});
}

// FIPS 180-4 SHA-256 for content cache keys. The input is a file snapshot,
// never a command-line argument to an external hashing utility.
string sha256(string bytes) {
    static constexpr uint32_t k[] = {
        0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
        0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
        0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
        0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
        0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
        0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
        0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
        0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
    };
    array<uint32_t,8> state = {0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,
                               0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19};
    const uint64_t bits = uint64_t(bytes.size()) * 8;
    bytes.push_back(char(128));
    while (bytes.size() % 64 != 56) bytes.push_back(0);
    for (int i = 56; i >= 0; i -= 8) bytes.push_back(char(bits >> i));
    auto rot = [](uint32_t x, int n) { return (x >> n) | (x << (32 - n)); };
    for (size_t block = 0; block < bytes.size(); block += 64) {
        uint32_t w[64] = {};
        for (int i = 0; i < 64; ++i)
            w[i/4] = (w[i/4] << 8) | uint8_t(bytes[block+i]);
        for (int i = 16; i < 64; ++i) {
            auto x = w[i-15], y = w[i-2];
            w[i] = w[i-16] + (rot(x,7)^rot(x,18)^(x>>3)) +
                   w[i-7] + (rot(y,17)^rot(y,19)^(y>>10));
        }
        auto [a,b,c,d,e,f,g,h] = state;
        for (int i = 0; i < 64; ++i) {
            uint32_t t = h + (rot(e,6)^rot(e,11)^rot(e,25)) + ((e&f)^(~e&g)) + k[i] + w[i];
            uint32_t u = (rot(a,2)^rot(a,13)^rot(a,22)) + ((a&b)^(a&c)^(b&c));
            h=g; g=f; f=e; e=d+t; d=c; c=b; b=a; a=t+u;
        }
        array<uint32_t,8> add = {a,b,c,d,e,f,g,h};
        for (int i = 0; i < 8; ++i) state[i] += add[i];
    }
    string hex;
    for (uint32_t word : state)
        for (int n = 28; n >= 0; n -= 4) hex += "0123456789abcdef"[(word >> n) & 15];
    return hex;
}

bool matches(const string &file, const string &digest) {
    return digest.size() == 64 && fs::is_regular_file(fs::symlink_status(fs::u8path(file))) &&
           sha256(readFile(file)) == digest;
}

string rmiHash(const string &text) {
    istringstream stream(text);
    string line, hash;
    getline(stream, line);
    if (line != "RMI1" && line != "RMI1\r") fail("Invalid RMI1 magic header");
    while (getline(stream, line)) {
        if (line.compare(0, 5, "HASH ")) continue;
        if (!hash.empty()) fail("Duplicate RMI1 HASH");
        istringstream value(line.substr(5));
        string extra;
        value >> hash;
        if (hash.size() != 16 || value >> extra ||
            hash.find_first_not_of("0123456789ABCDEFabcdef") != string::npos)
            fail("Invalid RMI1 HASH value");
        for (char &c : hash) c = tolower(c);
    }
    if (hash.empty()) fail("Missing HASH line in RMI1 interface");
    return hash;
}

struct Temp {
    string path;
    explicit Temp(const string &prefix) {
#ifdef _WIN32
        static unsigned sequence;
        for (int i = 0; i < 256; ++i) {
            path = prefix + ".tmp." + to_string(GetCurrentProcessId()) + "." + to_string(++sequence);
            HANDLE file = CreateFileW(fs::u8path(path).c_str(), GENERIC_WRITE, 0, nullptr,
                                      CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr);
            if (file != INVALID_HANDLE_VALUE) {
                CloseHandle(file);
                return;
            }
            if (GetLastError() != ERROR_FILE_EXISTS) break;
        }
        fail("Cannot create temporary file for " + prefix);
#else
        path = prefix + ".tmp.XXXXXX";
        int fd = mkstemp(path.data());
        if (fd < 0) fail("Cannot create temporary file for " + prefix);
        close(fd);
#endif
    }
    ~Temp() {
        error_code ec;
        if (!path.empty()) fs::remove(fs::u8path(path), ec);
    }
    void write(const string &s) {
        ofstream stream;
        stream.exceptions(ios::badbit | ios::failbit);
        stream.open(fs::u8path(path), ios::binary);
        stream << s;
        stream.close();
    }
    void commit(const string &destination) {
        fs::rename(fs::u8path(path), fs::u8path(destination));
        path.clear();
    }
};

#ifdef _WIN32
struct OwnedHandle {
    HANDLE value;
    ~OwnedHandle() { if (value && value != INVALID_HANDLE_VALUE) CloseHandle(value); }
};

// Quote one argv element for the MSVC CRT. In particular, double backslashes
// before the closing quote, including a directory path's final separator.
wstring quoteWin(const string &s) {
    wstring result = L"\"";
    size_t slashes = 0;
    auto text = fs::u8path(s).wstring();
    for (wchar_t c : text) {
        if (c == L'\\') {
            ++slashes;
            continue;
        }
        result.append(c == L'"' ? 2*slashes+1 : slashes, L'\\');
        slashes = 0;
        result += c;
    }
    result.append(2*slashes, L'\\');
    return result + L"\"";
}

void invoke(const Args &args, const string &label, const string &input = "",
            const string &output = "") {
    // Resolve a bare tool only in PATH, never implicitly in the working tree.
    fs::path tool = fs::u8path(args.front());
    if (!tool.has_parent_path()) {
        auto search = _wgetenv(L"PATH");
        if (!search || !*search) fail(label + " failed: no tool PATH");
        wstring resolved(32768, L'\0');
        DWORD length = SearchPathW(search, tool.c_str(), L".exe",
                                   DWORD(resolved.size()), resolved.data(), nullptr);
        if (!length || length >= resolved.size()) fail(label + " failed: missing " + args.front());
        resolved.resize(length);
        tool = resolved;
    }
    wstring command;
    for (auto &value : args) {
        if (!command.empty()) command += L" ";
        command += quoteWin(value);
    }
    SECURITY_ATTRIBUTES sa{sizeof(SECURITY_ATTRIBUTES), nullptr, TRUE};
    auto redirect = [&](const string &name, DWORD accessMode) {
        fs::path path = name.empty() ? fs::path(L"NUL") : fs::u8path(name);
        HANDLE h = CreateFileW(path.c_str(), accessMode, FILE_SHARE_READ | FILE_SHARE_WRITE,
                               &sa, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
        if (h == INVALID_HANDLE_VALUE) fail("Cannot redirect " + name);
        return h;
    };
    OwnedHandle in{redirect(input, GENERIC_READ)}, out{redirect(output, GENERIC_WRITE)};
    HANDLE err = nullptr;
    HANDLE self = GetCurrentProcess();
    if (!DuplicateHandle(self, GetStdHandle(STD_ERROR_HANDLE), self, &err,
                         0, TRUE, DUPLICATE_SAME_ACCESS))
        err = redirect("", GENERIC_WRITE);
    OwnedHandle errorStream{err};
    STARTUPINFOW startup{};
    startup.cb = sizeof(startup);
    startup.dwFlags = STARTF_USESTDHANDLES;
    startup.hStdInput = in.value;
    startup.hStdOutput = out.value;
    startup.hStdError = err;
    PROCESS_INFORMATION info{};
    if (!CreateProcessW(tool.c_str(), command.data(), nullptr, nullptr, TRUE, 0, nullptr,
                        nullptr, &startup, &info))
        fail(label + " failed: cannot launch " + args.front());
    OwnedHandle process{info.hProcess}, threadHandle{info.hThread};
    if (WaitForSingleObject(process.value, 120000) != WAIT_OBJECT_0) {
        TerminateProcess(process.value, 1);
        WaitForSingleObject(process.value, 5000);
        fail(label + " timed out");
    }
    DWORD status;
    if (!GetExitCodeProcess(process.value, &status) || status) fail(label + " failed");
}
#else
void invoke(const Args &args, const string &label, const string &input = "/dev/null",
            const string &output = "/dev/null") {
    vector<char *> argv;
    for (const auto &s : args) argv.push_back(const_cast<char *>(s.c_str()));
    argv.push_back(nullptr);
    auto child = fork();
    if (child < 0) fail("Cannot fork " + args.front());
    if (!child) {
        setpgid(0, 0);
        int in = open(input.c_str(), O_RDONLY);
        int out = open(output.c_str(), O_WRONLY | O_TRUNC);
        if (in < 0 || out < 0 || dup2(in, 0) < 0 || dup2(out, 1) < 0) _exit(126);
        if (in > 2) close(in);
        if (out > 2) close(out);
        execvp(argv[0], argv.data());
        perror(argv[0]);
        _exit(127);
    }
    setpgid(child, child);
    int status = 0;
    auto deadline = chrono::steady_clock::now() + chrono::seconds(120);
    while (true) {
        auto rc = waitpid(child, &status, WNOHANG);
        if (rc == child) break;
        if (rc < 0 && errno != EINTR) fail("waitpid failed");
        if (chrono::steady_clock::now() > deadline) {
            kill(-child, SIGKILL);
            while (waitpid(child, nullptr, 0) < 0 && errno == EINTR) {}
            fail(label + " timed out");
        }
        this_thread::sleep_for(chrono::milliseconds(2));
    }
    if (!WIFEXITED(status) || WEXITSTATUS(status) != 0) fail(label + " failed");
}

#endif

string field(const J &j, const string &key, string fallback = {}) {
    if (j[key].tag == 'z') return fallback;
    if (j[key].tag != 's' || j[key].str.find('\0') != string::npos)
        fail("Expected string for " + key);
    return j[key].str;
}
bool flag(const J &j, const string &key, bool fallback = false) {
    if (j[key].tag == 'z') return fallback;
    if (j[key].tag != 'b') fail("Expected boolean for " + key);
    return j[key].str == "true";
}

struct Module {
    string name, source;
    bool lib = true;
    Args deps;
    set<string> closure;
};
struct Project {
    string manifest, target, entry, cache, out, compiler, runtime, cc;
    bool compileOnly = false, compat = false, json = false;
    map<string, Module> modules;
    Args names, order;

    void add(Module m) {
        if (m.name.empty() || m.name == "." || m.name == ".." ||
            m.name.find_first_of("/\\") != string::npos || m.name.find('\0') != string::npos)
            fail("Invalid module name: " + m.name);
#ifdef _WIN32
        if (m.name.find_first_of(":<>|?*\"") != string::npos)
            fail("Invalid Windows module name: " + m.name);
#endif
        if (modules.count(m.name)) fail("Duplicate module name: " + m.name);
        if (names.size() >= 1024) fail("Too many modules (maximum 1024)");
        names.push_back(m.name);
        modules.emplace(m.name, move(m));
    }
    void load() {
        manifest = absolutePath(manifest.empty() ? "runelle2.json" : manifest);
        fs::path dir = fs::u8path(manifest).parent_path();
        const J root = J::parse(readFile(manifest));
        if (target.empty()) target = field(root, "target");
        if (entry.empty()) entry = field(root, "entry");
        if (cache.empty()) cache = (dir / fs::u8path(field(root, "cacheDir", ".runelle-cache"))).u8string();
        if (out.empty() && !field(root, "out").empty()) out = (dir / fs::u8path(field(root, "out"))).u8string();
        compat = compat || flag(root, "stage4Compat");
        auto fromJson = [&](string name, const J &row) {
            Module m;
            m.name = name;
            string file = field(row, "src");
            if (file.empty()) fail("Missing src for module " + name);
            m.source = absolutePath((dir / fs::u8path(file)).u8string());
            m.lib = flag(row, "lib", !(name == entry || flag(row, "entry")));
            if (row["deps"].tag != 'z' && row["deps"].tag != 'a') fail("Expected deps array");
            for (const J &dep : row["deps"].arr) {
                if (dep.tag != 's') fail("Expected module name in deps");
                m.deps.push_back(dep.str);
            }
            add(move(m));
        };
        const J &list = root["modules"];
        for (const auto &m : list.arr) fromJson(field(m, "name"), m);
        for (const auto &key : list.keys) fromJson(key, list[key]);
        if (names.empty()) fail("Project must define a non-empty modules array or object");
    }
    void spec(const string &arg) {
        auto eq = arg.find('=');
        if (eq == string::npos || !eq) fail("Invalid --module spec: " + arg);
        Module m;
        m.name = arg.substr(0, eq);
        string file = arg.substr(eq + 1);
        auto colon = file.rfind(':');
        if (colon != string::npos && colon > 1) {
            istringstream list(file.substr(colon + 1));
            string item;
            while (getline(list, item, ',')) {
                auto start = item.find_first_not_of(" \t");
                if (start != string::npos)
                    m.deps.push_back(item.substr(start, item.find_last_not_of(" \t") - start + 1));
            }
            file.resize(colon);
        }
        m.source = absolutePath(file);
        add(move(m));
    }
    void sortModules() {
        map<string,int> state;
        Args stack;
        auto visit = [&](auto &&visit, const string &key) -> void {
            if (state[key] == 2) return;
            if (state[key] == 1) {
                string path;
                for (auto i = find(stack.begin(), stack.end(), key); i != stack.end(); ++i)
                    path += *i + " -> ";
                fail("Dependency cycle detected: " + path + key);
            }
            state[key] = 1;
            stack.push_back(key);
            Module &m = modules.at(key);
            for (auto &dep : m.deps) {
                if (!modules.count(dep)) fail("Module " + key + " depends on unknown module " + dep);
                visit(visit, dep);
                auto &trans = modules.at(dep).closure;
                m.closure.insert(dep);
                m.closure.insert(trans.begin(), trans.end());
            }
            stack.pop_back();
            order.push_back(key);
            state[key] = 2;
        };
        for (const auto &name : names) visit(visit, name);
    }
    void parse(int argc, char **argv) {
        string rc4, rc6;
        for (int i = 1; i < argc; ++i) {
            string a = argv[i];
            auto value = [&]() -> string {
                if (++i == argc || !*argv[i]) fail("Missing value for " + a);
                return argv[i];
            };
            if (a == "-h" || a == "--help") {
                cout << "runelle2-graph [runelle2.json | --manifest FILE | --project DIR]\n"
                        "  [--module NAME=FILE[:DEP,...] ...] [--entry NAME] [-o EXE]\n"
                        "  [--target x64-elf|win64-coff|arm64-elf|arm64-macho]\n"
                        "  [--cache-dir DIR] [--compile-only] [--json] [--cc CC]\n"
                        "  [--rc6 COMPILER] [--rt6 OBJECT] [--stage4-compat --rc4 COMPILER]\n";
                exit(0);
            } else if (a == "--module") spec(value());
            else if (a == "--manifest" || a == "-m") manifest = value();
            else if (a == "--project" || a == "-p") manifest = value() + "/runelle2.json";
            else if (a == "--entry") entry = value();
            else if (a == "--target") target = value();
            else if (a == "--cache-dir") cache = value();
            else if (a == "-o" || a == "--out") out = value();
            else if (a == "--cc") cc = value();
            else if (a == "--rc6") rc6 = value();
            else if (a == "--rt6") runtime = value();
            else if (a == "--rc4") rc4 = value();
            else if (a == "--stage4-compat") compat = true;
            else if (a == "--compile-only") compileOnly = true;
            else if (a == "--json") json = true;
            else if (!a.empty() && a[0] != '-' && manifest.empty())
                manifest = fs::u8path(a).extension() == ".json" ? a : a + "/runelle2.json";
            else fail("Unknown option: " + a);
        }
        if (names.empty()) load();
        else if (!entry.empty() && modules.count(entry)) modules.at(entry).lib = false;
        if (!entry.empty() && !modules.count(entry)) fail("Unknown entry module: " + entry);
        if (target.empty()) target = hostTarget;
        if (target == "linux-x64") target = "x64-elf";
        if (target != "x64-elf" && target != "arm64-elf" &&
            target != "arm64-macho" && target != "win64-coff") fail("Unsupported target: " + target);
        sortModules();
        cache = absolutePath(cache.empty() ? ".runelle-cache" : cache);
        if (!out.empty()) out = absolutePath(out);
        auto bin = binDir();
#ifdef _WIN32
        if (cc.empty()) cc = env("RUNELLE_CC", "link.exe");
        const char *rc4name = "rc4opt_3.exe", *rc6name = "rc6_3.exe";
#else
        if (cc.empty()) cc = env("RUNELLE_CC", "cc");
        const char *rc4name = "rc4opt_3", *rc6name = "rc6_3";
#endif
        if (compat) {
            compiler = rc4.empty() ? env("RUNELLE_RC4", (bin / rc4name).u8string()) : rc4;
            runtime = env("RUNELLE_RT4", (bin / "runtime-stage4.o").u8string());
        } else {
            compiler = rc6.empty() ? env("RUNELLE_RC6", (bin / rc6name).u8string()) : rc6;
            if (runtime.empty()) {
                fs::path sibling = fs::u8path(compiler).parent_path() / "runtime-stage6-vheap.o";
                runtime = env("RUNELLE_RT6", (fs::exists(sibling) ? sibling : bin / sibling.filename()).u8string());
            }
        }
        compiler = absolutePath(compiler);
        runtime = absolutePath(runtime);
        if (!executable(compiler))
            fail("Compiler not found: " + compiler + (compat ? " (pass --rc4)" : " (pass --rc6)"));
    }
};

struct CacheLock {
#ifdef _WIN32
    HANDLE lock;
    explicit CacheLock(const string &dir) {
        fs::create_directories(fs::u8path(dir));
        auto name = fs::u8path(dir) / ".graph.lock";
        for (int attempt = 0; attempt < 1200; ++attempt) {
            lock = CreateFileW(name.c_str(), GENERIC_WRITE, 0, nullptr, OPEN_ALWAYS,
                               FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
            if (lock != INVALID_HANDLE_VALUE) return;
            if (GetLastError() != ERROR_SHARING_VIOLATION) break;
            Sleep(100);
        }
        fail("Cannot lock cache directory: " + dir);
    }
    ~CacheLock() { CloseHandle(lock); }
#else
    int fd;
    explicit CacheLock(const string &dir) {
        fs::create_directories(dir);
        fd = open(dir.c_str(), O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW);
        if (fd < 0 || flock(fd, LOCK_EX) < 0) fail("Cannot lock cache directory: " + dir);
    }
    ~CacheLock() { close(fd); }
#endif
};

struct Build {
    const Project &p;
    string cacheFile, dir, ext, compilerSha;
    J next, result, hashes = J::object();
    Args objects, libraries;
    explicit Build(const Project &project) : p(project) {
        cacheFile = p.cache + "/graph.json";
        dir = p.cache + (p.compat ? "/stage4-compat/" : "/") + p.target + "/";
        ext = p.target == "win64-coff" ? ".obj" : ".o";
        compilerSha = sha256(readFile(p.compiler));
        string mode = p.compat ? "stage4-compat" : "stage6";
        next = J{{"version",1},{"mode",mode},{"target",p.target}};
        result = J{{"mode",mode},{"target",p.target},{"cacheFile",cacheFile},
                   {"out",J()},{"relinked",false},{"objects",J::object()},{"rmis",J::object()},
                   {"order",J::array()},{"compiled",J::array()},{"skipped",J::array()}};
        for (const auto &name : p.order) result["order"].arr.emplace_back(name);
    }

    J previous() const {
        if (!fs::is_regular_file(fs::symlink_status(fs::u8path(cacheFile)))) return J();
        try {
            const J old = J::parse(readFile(cacheFile));
            if (old["version"].integer() == 1 && old["target"].str == p.target &&
                old["mode"].str == next["mode"].str &&
                (p.compat || old["compiler_sha256"].str == compilerSha)) return old;
        } catch (const runtime_error &) {
            // An unreadable or incomplete cache is treated as a cold build.
        }
        return J();
    }

    void compile(const Module &m, const J &prev) {
        string sourceSha = sha256(readFile(m.source));
        string obj = dir + m.name + ext, rmi = dir + m.name + ".rmi";
        Args args{p.compiler, m.source};
        if (m.lib) args.push_back("--lib");
        args.insert(args.end(), {"--target",p.target});
        J deps = J::object(), depOrder = J::array();
        for (const auto &d : p.order) {
            if (!m.closure.count(d)) continue;
            deps[d] = next["modules"][d]["emitted_rmi_hash"];
            depOrder.arr.emplace_back(d);
            args.insert(args.end(), {"--import-rmi",result["rmis"][d].str});
        }
        // The RMI1 HASH drives dependent invalidation. The separate SHA checks
        // catch a damaged interface or output even with an intact HASH line.
        bool skip = prev["is_lib"].dump() == J(m.lib).dump() &&
            prev["source_sha256"].str == sourceSha &&
            prev["src"].str == m.source &&
            prev["dep_rmi_hashes"].dump() == deps.dump() &&
            prev["dep_order"].dump() == depOrder.dump() &&
            matches(obj, prev["obj_sha256"].str) && matches(rmi, prev["rmi_sha256"].str);
        if (skip) {
            try { skip = rmiHash(readFile(rmi)) == prev["emitted_rmi_hash"].str; }
            catch (const runtime_error &) { skip = false; }
        }
        string hash, objectSha, rmiSha;
        if (skip) {
            hash = prev["emitted_rmi_hash"].str;
            objectSha = prev["obj_sha256"].str;
            rmiSha = prev["rmi_sha256"].str;
        } else {
            Temp newObj(obj), newRmi(rmi);
            args.insert(args.end(), {"--emit-rmi",newRmi.path,"-o",newObj.path});
            invoke(args, "Compilation of " + m.name);
            auto text = readFile(newRmi.path);
            hash = rmiHash(text);
            rmiSha = sha256(move(text));
            if (!fs::file_size(fs::u8path(newObj.path))) fail("Compiler produced no object: " + m.name);
            objectSha = sha256(readFile(newObj.path));
            if (sha256(readFile(m.source)) != sourceSha) fail("Source changed during compilation: " + m.name);
            newObj.commit(obj);
            newRmi.commit(rmi);
        }
        (m.lib ? libraries : objects).push_back(obj);
        hashes[m.name] = objectSha;
        string action = skip ? "skipped" : "compiled";
        result[action].arr.emplace_back(m.name);
        result["objects"][m.name] = obj;
        result["rmis"][m.name] = rmi;
        J row{{"src",m.source},{"source_sha256",sourceSha},{"dep_rmi_hashes",deps},
              {"emitted_rmi_hash",hash},{"obj_path",obj},{"rmi_path",rmi},{"is_lib",m.lib}};
        J detail = row;
        detail["name"] = m.name;
        detail["action"] = action;
        detail["rmi_changed"] = hash != prev["emitted_rmi_hash"].str;
        result["modules"][m.name] = move(detail);
        row["obj_sha256"] = objectSha;
        row["rmi_sha256"] = rmiSha;
        row["dep_order"] = move(depOrder);
        next["modules"][m.name] = move(row);
    }

    // Stage-4 compilers take one translation unit on stdin and return an object
    // on stdout. The host must supply the compiler for the requested target.
    void combined(const J &prev) {
        J sources = J::object();
        string text;
        for (const auto &key : p.order) {
            string src = readFile(p.modules.at(key).source);
            sources[key] = sha256(src);
            text += src + "\n";
        }
        string obj = dir + "combined" + ext;
        string digest = sha256(text);
        bool skip = prev["compiler_sha256"].str == compilerSha &&
                    prev["combined_sha256"].str == digest &&
                    matches(obj, prev["obj_sha256"].str);
        if (!skip) {
            Temp input(obj), output(obj);
            input.write(text);
            invoke({p.compiler}, "Stage-4 compat compilation", input.path, output.path);
            if (!fs::file_size(fs::u8path(output.path))) fail("Empty Stage-4 object");
            output.commit(obj);
        }
        string objectSha = sha256(readFile(obj));
        objects.push_back(obj);
        hashes["combined"] = objectSha;
        result[skip ? "skipped" : "compiled"] = result["order"];
        result["objects"]["combined"] = obj;
        next["stage4"] = J{{"compiler_sha256",compilerSha},{"combined_sha256",digest},
            {"source_hashes",sources},{"obj_path",obj},{"obj_sha256",objectSha},
            {"out",J()},{"rt4_sha256",J()}};
    }

    void link(const J &prev) {
        next["link"] = J();
        if (p.out.empty() || p.compileOnly || objects.empty() || p.target != hostTarget) return;
        if (!fs::is_regular_file(fs::u8path(p.runtime))) fail("Runtime object not found: " + p.runtime);
        string runtimeSha = sha256(readFile(p.runtime));
        Args args{p.cc};
#ifdef _WIN32
        args.insert(args.end(), {"/nologo","/INCREMENTAL:NO","/Brepro"});
#elif defined(__linux__)
        args.push_back("-no-pie");
#endif
        args.insert(args.end(), objects.begin(), objects.end());
        args.insert(args.end(), libraries.rbegin(), libraries.rend());
        args.push_back(p.runtime);
#ifdef _WIN32
        args.push_back("kernel32.lib");
#elif defined(__APPLE__)
        args.push_back("-Wl,-no_uuid");
#elif defined(__linux__)
        args.push_back("-Wl,-z,noexecstack");
#endif
        J linkOrder = J::array();
        for (auto &arg : args) linkOrder.arr.emplace_back(arg);
        bool skip = prev["out"].str == p.out && prev["runtime_sha256"].str == runtimeSha &&
            prev["obj_sha256s"].dump() == hashes.dump() && prev["args"].dump() == linkOrder.dump() &&
            matches(p.out, prev["out_sha256"].str) && executable(p.out);
        if (!skip) {
            fs::create_directories(fs::u8path(p.out).parent_path());
            Temp tmp(p.out);
#ifdef _WIN32
            args.push_back("/OUT:" + tmp.path);
#else
            args.insert(args.end(), {"-o",tmp.path});
#endif
            invoke(args, "Linking " + p.out);
            if (!fs::file_size(fs::u8path(tmp.path)) || !executable(tmp.path))
                fail("Linker produced no executable: " + p.out);
            tmp.commit(p.out);
            result["relinked"] = true;
        }
        result["out"] = p.out;
        next["link"] = J{{"out",p.out},{"obj_sha256s",hashes},{"runtime_sha256",runtimeSha},
                         {"out_sha256",sha256(readFile(p.out))},{"args",linkOrder}};
        if (p.compat) {
            next["stage4"]["rt4_sha256"] = runtimeSha;
            next["stage4"]["out"] = p.out;
        }
    }

    void run() {
        // Detect accidental input/output aliases before creating any artifacts.
        set<string> used;
        auto key = [](const string &file) {
            auto name = fs::weakly_canonical(fs::u8path(file)).generic_u8string();
#if defined(_WIN32) || defined(__APPLE__)
            // Conservatively reject ASCII case-only aliases even when a
            // particular volume has case sensitivity enabled.
            for (char &c : name) if (c >= 'A' && c <= 'Z') c += 'a' - 'A';
#endif
            return name;
        };
        auto reserve = [&](const string &file) {
            if (!used.insert(key(file)).second) fail("Conflicting output path: " + file);
        };
        for (auto &kv : p.modules) used.insert(key(kv.second.source));
        for (auto &file : {p.manifest, p.compiler, p.runtime})
            if (!file.empty()) used.insert(key(file));
#ifdef _WIN32
        reserve(p.cache + "/.graph.lock");
#endif
        reserve(cacheFile);
        if (!p.out.empty() && !p.compileOnly && p.target == hostTarget) reserve(p.out);
        if (p.compat) reserve(dir + "combined" + ext);
        else for (auto &name : p.order) {
            reserve(dir + name + ext);
            reserve(dir + name + ".rmi");
        }
        CacheLock lock(p.cache);
        fs::create_directories(fs::u8path(dir));
        if (fs::canonical(fs::u8path(dir)) != fs::canonical(fs::u8path(p.cache)) /
                (p.compat ? "stage4-compat/" + p.target : p.target))
            fail("Unexpected cache subdirectory link");
        const J old = previous();
        if (p.compat) combined(old["stage4"]);
        else {
            next["compiler_sha256"] = compilerSha;
            for (auto &name : p.order) compile(p.modules.at(name), old["modules"][name]);
        }
        link(old["link"]);
        Temp tmp(cacheFile);
        tmp.write(next.dump() + "\n");
        tmp.commit(cacheFile);
        if (p.json) cout << result.dump() << '\n';
        else cout << "[runelle2 build-graph] mode=" << result["mode"].str << " target=" << p.target
                  << " compiled=" << result["compiled"].arr.size() << "/" << p.order.size()
                  << " skipped=" << result["skipped"].arr.size() << "/" << p.order.size()
                  << " relinked=" << (result["relinked"].str == "true" ? "yes" : "no") << '\n';
    }
};
}

#ifdef _WIN32
int wmain(int argc, wchar_t **wideArgs) {
#else
int main(int argc, char **argv) {
#endif
    try {
#ifdef _WIN32
        Args args;
        for (int i = 0; i < argc; ++i) args.push_back(fs::path(wideArgs[i]).u8string());
        vector<char *> argv;
        for (auto &s : args) argv.push_back(s.data());
#endif
        Project project;
#ifdef _WIN32
        project.parse(argc, argv.data());
#else
        project.parse(argc, argv);
#endif
        Build(project).run();
        return 0;
    } catch (const exception &err) {
        cerr << "error: " << err.what() << '\n';
        return 1;
    }
}
