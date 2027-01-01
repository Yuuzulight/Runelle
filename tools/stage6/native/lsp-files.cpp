// One explicit startup path at a time. The protocol loop cannot call this
// adapter with client data. Trust the launcher to keep the directory stable.
#include <cstring>
#include <filesystem>
#include <fstream>
#include <cstdint>
#ifdef _WIN32
#define NOMINMAX
#include <windows.h>
#include <fcntl.h>
#include <io.h>
#endif

extern "C" uint8_t *r6_tether_enter(uint64_t, uint64_t *);
extern "C" int64_t r6_tether_exit(uint64_t);
extern "C" uint64_t r6_alloc(uint64_t);

extern "C" int64_t r6_lsp_binary() {
#ifdef _WIN32
    return _setmode(_fileno(stdin), _O_BINARY) == -1 ? 0 : 1;
#else
    return 1;
#endif
}

static uint64_t bytes(const std::string &s) {
    auto h = r6_alloc(s.size());
    std::memcpy(r6_tether_enter(h, nullptr), s.data(), s.size());
    r6_tether_exit(h);
    return h;
}

extern "C" int64_t r6_lsp_snapshot(uint64_t handle, uint64_t row) try {
    namespace fs = std::filesystem;
    uint64_t n;
    char buf[1024];
    auto p = r6_tether_enter(handle, &n);
    if (n <= sizeof buf) std::memcpy(buf,p,n);
    r6_tether_exit(handle);
    if (!n || n > sizeof buf || std::memchr(buf,0,n)) return 0;
    auto path = fs::u8path(buf,buf+n);
    if (!path.is_absolute() || path.extension() != ".runelle" ||
        path != path.lexically_normal()) return 0;
#ifdef _WIN32
    if (path.root_name().native().size()!=2 || std::memchr(buf+2,':',n-2)) return 0;
#endif
    for (auto item = path; item != path.root_path(); item = item.parent_path()) {
        if (fs::is_symlink(fs::symlink_status(item))) return 0;
#ifdef _WIN32
        if (GetFileAttributesW(item.c_str()) & FILE_ATTRIBUTE_REPARSE_POINT) return 0;
#endif
    }
    if (!fs::is_regular_file(path) || fs::file_size(path)>65536) return 0;
    std::ifstream f(path,std::ios::binary);
    std::string source(65537,0);
    f.read(source.data(),source.size());
    if (!f.eof() || f.bad() || f.gcount() <= 0 || f.gcount()>65536) return 0;
    source.resize(f.gcount());
    if (source.find('\0')!=std::string::npos) return 0;
    std::string uri="file://";
#ifdef _WIN32
    uri+='/';
#endif
    const char *hex="0123456789ABCDEF";
    for (unsigned char c : path.generic_u8string()) {
        if ((c>='a' && c<='z') || (c>='A' && c<='Z') || (c>='0' && c<='9') ||
            std::strchr("-_.~/:",c)) uri+=c;
        else { uri+='%'; uri+=hex[c>>4]; uri+=hex[c&15]; }
    }
    uint64_t slots[]={bytes(uri),bytes(source)};
    auto dst=r6_tether_enter(row,&n);
    if (n==sizeof slots) std::memcpy(dst,slots,sizeof slots);
    r6_tether_exit(row);
    return n==sizeof slots;
} catch (...) { return 0; }
