#include "manifest.hpp"
#include "solver.hpp"
#ifdef RN_RUNTIME_TLS
#include "runtime-transport.hpp"
#else
#include "transport.hpp"
#endif
#include <ctime>
#include <filesystem>
#include <iostream>
#include <set>
#include <fcntl.h>
#ifdef __APPLE__
#include <stdio.h> // renamex_np and RENAME_SWAP
#endif
#ifdef _WIN32
#include <windows.h>
#include <aclapi.h>
#include <sddl.h>
#include <openssl/rand.h>
#else
#include <sys/file.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

extern "C" uint64_t r6_len(uint64_t);
extern "C" int64_t r6_get8(uint64_t,uint64_t);

extern "C" int64_t rn_snapshot_allowed(uint64_t,uint64_t,int64_t);
extern "C" int64_t rn_version_allowed(int64_t,int64_t);

namespace {
namespace fs = std::filesystem;
using std::string;
using rn::check;
constexpr size_t index_limit = 256 * 1024;

string argument(uint64_t h) {
    auto n = r6_len(h);
    check(n && n <= 4096, "invalid argument length");
    string value;
    for (uint64_t j=0; j<n; ++j) value += static_cast<char>(r6_get8(h,j));
    return value;
}

#ifdef _WIN32
#include "ntfs.inc"
#else
struct fd {
    int value;
    explicit fd(int n): value(n) { check(n>=0, "file open failed"); }
    fd(const fd&) = delete;
    ~fd() { close(value); }
};

void private_dir(const fs::path& path) {
    struct stat s{};
    check(lstat(path.c_str(), &s)==0 && S_ISDIR(s.st_mode) && s.st_uid==geteuid() &&
          !(s.st_mode & 0077), "require a private owned directory");
}

string read_file(const fs::path& path, size_t limit) {
    fd f(open(path.c_str(), O_RDONLY|O_CLOEXEC|O_NOFOLLOW|O_NONBLOCK));
    struct stat s{};
    check(fstat(f.value,&s)==0 && S_ISREG(s.st_mode) && s.st_nlink==1 &&
          (s.st_uid==geteuid() || s.st_uid==0) && !(s.st_mode & 0022) &&
          s.st_size>=0 && static_cast<uint64_t>(s.st_size)<=limit, "unsafe or oversized file");
    string bytes(static_cast<size_t>(s.st_size),'\0');
    for (size_t pos=0; pos<bytes.size();) {
        auto n=read(f.value,bytes.data()+pos,bytes.size()-pos);
        check(n>0,"short read");
        pos+=n;
    }
    char extra;
    check(read(f.value,&extra,1)==0,"file changed during read");
    return bytes;
}

void save(const fs::path& path, const string& bytes) {
    fd f(open(path.c_str(),O_CREAT|O_EXCL|O_WRONLY|O_NOFOLLOW|O_CLOEXEC,0600));
    for (size_t pos=0; pos<bytes.size();) {
        auto n=write(f.value,bytes.data()+pos,bytes.size()-pos);
        check(n>0,"short write");
        pos+=n;
    }
    check(fsync(f.value)==0,"file sync failed");
}

void sync_dir(const fs::path& path) {
    fd dir(open(path.c_str(),O_DIRECTORY|O_RDONLY|O_NOFOLLOW|O_CLOEXEC));
    check(fsync(dir.value)==0,"directory sync failed");
}

struct staging {
    fs::path path;
    explicit staging(const fs::path& base) {
        auto pattern=(base/".stage-XXXXXX").string();
        check(mkdtemp(pattern.data())!=nullptr,"cannot stage package");
        path=pattern;
    }
    ~staging() {
        std::error_code ignored;
        fs::remove_all(path,ignored);
    }
};

using Files = std::vector<std::pair<string,string>>;

void verify_tree(const fs::path& object,const Files& files) {
    private_dir(object);
    const auto tree=object/"src";
    private_dir(tree);
    std::set<fs::path> expected;
    for (auto& entry: files) {
        for (auto p=fs::path(entry.first); !p.empty(); p=p.parent_path()) expected.insert(p);
    }
    // Inspect directory entries before opening any package paths. Never follow links.
    for (const auto& file: fs::recursive_directory_iterator(tree)) {
        const auto kind=file.symlink_status();
        check((fs::is_regular_file(kind) || fs::is_directory(kind)) &&
              expected.erase(file.path().lexically_relative(tree))==1,"unexpected package entry");
    }
    check(expected.empty(),"missing package entry");
    for (auto& [path,bytes]: files)
        check(read_file(tree/path,bytes.size())==bytes,"installed file differs");
}

void store_object(const fs::path& base,const fs::path& object,const Files& files,
             const string& bytes) {
    staging scratch(base);
    if (fs::symlink_status(object).type()==fs::file_type::not_found) {
        const auto next=scratch.path/"object", tree=next/"src";
        check(mkdir(next.c_str(),0700)==0 && mkdir(tree.c_str(),0700)==0,"cannot create object");
        save(next/"archive",bytes);
        for (auto& [path,content]: files) {
            fs::create_directories((tree/path).parent_path());
            save(tree/path,content);
        }
        std::vector<fs::path> dirs{next,tree};
        for (auto& e: fs::recursive_directory_iterator(tree))
            if (e.is_directory()) dirs.push_back(e.path());
        for (auto it=dirs.rbegin(); it!=dirs.rend(); ++it) sync_dir(*it);
        fs::rename(next,object);
        sync_dir(base);
    } else {
        private_dir(object);
        check(read_file(object/"archive",bytes.size())==bytes,"stored archive differs");
        verify_tree(object,files);
    }
}

void publish(const fs::path& base,const string& lock) {
    staging scratch(base);
    // Only the final rename advances the selected version and rollback floor.
    save(scratch.path/"next",lock);
    fs::rename(scratch.path/"next",base/"registry.lock");
    sync_dir(base);
}

#endif

void validate_origin(const string& origin,bool test) {
    const string prefix=test ? (origin.rfind("https:",0)==0 ?
        "https://127.0.0.1:" : "http://127.0.0.1:") : "https://";
    check(origin.size()<=300 && origin.rfind(prefix,0)==0,"untrusted registry origin");
    auto rest=origin.substr(prefix.size());
    if (!test) {
        const auto colon=rest.find(':');
        const auto host=rest.substr(0,colon);
        check(!host.empty() && host.size()<=253 && host.front()!='.' && host.back()!='.' &&
              host.find("..")==string::npos,"bad host");
        for (auto c: host) check(rn::bundle_v1::alnum(c)||c=='.'||c=='-',"bad origin");
        if (colon==string::npos) return;
        rest.erase(0,colon+1);
    }
    check(rn::decimal(rest)<=65535,"bad port");
}

#include "graph.inc"

void execute(int64_t mode,const string& name,const string& range,const fs::path& root,
             const fs::path& key,const string& origin) {
    check(mode>=1 && mode<=8 && rn::bundle_v1::valid_name(name),"invalid request");
    const bool test=(mode-1)%4>=2, locked=(mode%2)==0;
    validate_origin(origin,test);
    if (!locked) rn::begin_downloads();
    check(range=="*" || rn::valid_version(range.substr(range.find_first_of("^~=")==0 ? 1 : 0)),
          "invalid version constraint");
    if (mode>4) return graph(name,range,root,key,origin,test,locked);
#ifdef _WIN32
    throw std::runtime_error("Windows requires graph-update or graph-locked");
#else
    rn::publisher pub(read_file(key,4096));
    private_dir(root);
    const auto base=root/name;
    if (!locked && mkdir(base.c_str(),0700)==0) sync_dir(root);
    private_dir(base);
    fd guard(open(base.c_str(),O_RDONLY|O_DIRECTORY|O_CLOEXEC|O_NOFOLLOW));
    check(flock(guard.value,LOCK_EX|LOCK_NB)==0,"package busy");
    const auto lock=base/"registry.lock";
    const string pin="runelle-lock/v1 "+pub.fingerprint+" "+origin+" ";
    string previous;
    rn::selection prior{};
    if (fs::symlink_status(lock).type()!=fs::file_type::not_found) {
        auto state=read_file(lock,index_limit+1024);
        auto pos=state.find('\n');
        check(pos!=string::npos && state.rfind(pin,0)==0, "publisher or registry changed");
        auto meta=rn::fields(state.substr(0,pos),6);
        previous=state.substr(pos+1);
        prior=rn::resolve(previous,pub,name,meta[3]);
        check(meta[4]==prior.version && meta[5]==prior.digest,"invalid lock selection");
        if (locked) check(meta[3]==range,"constraint changed");
    } else {
        check(!locked && fs::is_empty(base),"missing lock");
    }
    const auto url=origin+"/v1/packages/"+name;
    const auto snapshot=locked ? previous : rn::get(url+"/signed-index",index_limit,test);
    const auto next=rn::resolve(snapshot,pub,name,range);
    const auto now=std::time(nullptr);
    check(rn_snapshot_fresh(next.expires,now),"expired snapshot");
    if (!previous.empty()) {
        check(rn_snapshot_allowed(prior.serial,next.serial,snapshot==previous),"snapshot rollback or equivocation");
        const int order=rn::compare_versions(next.version,prior.version);
        check(rn_version_allowed(order,next.version==prior.version && next.digest==prior.digest),
              "version rollback or replacement");
    }
    const auto object=base/next.digest;
    if (locked) private_dir(object);
    const auto bytes=locked ? read_file(object/"archive",next.size)
                            : rn::get(url+"/"+next.version+"/archive",next.size,test);
    auto files=rn::authenticate(next,pub,name,bytes);
    const auto fetched=std::time(nullptr);
    check(rn_snapshot_fresh(next.expires,fetched),"expired during fetch");
    if (locked) verify_tree(object,files);
    else {
        store_object(base,object,files,bytes);
        publish(base,pin+range+" "+next.version+" "+next.digest+"\n"+snapshot);
    }
    std::cout << (object/"src").string() << '\n';
#endif
}
} // namespace

extern "C" int64_t rn_registry(int64_t mode,uint64_t name,uint64_t range,
                               uint64_t root,uint64_t key,uint64_t origin) noexcept {
    try {
        execute(mode,argument(name),argument(range),argument(root),argument(key),argument(origin));
        return 0;
    } catch (const std::exception& e) {
        std::cerr << "runelle2-registry: " << e.what() << '\n';
        return 1;
    }
}
