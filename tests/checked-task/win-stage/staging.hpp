#pragma once
#define NOMINMAX
#include <windows.h>
#include <aclapi.h>
#include <sddl.h>
#include <bcrypt.h>
#include <filesystem>
#include <memory>
#include <set>
#include <vector>
#include <cstring>
#include "receipt.hpp"

namespace stage {
namespace fs = std::filesystem;
namespace rn = graph_digest;
// Supply the registry helper's random-byte dependency with Windows CNG.
inline int RAND_bytes(unsigned char* p, int n) {
    return BCryptGenRandom(nullptr,p,static_cast<ULONG>(n),BCRYPT_USE_SYSTEM_PREFERRED_RNG)==0;
}
#include "../../../tools/stage6/registry/ntfs.inc"

// Only fixed child names below a trusted local tree. Hold ancestor handles
// without delete sharing through publication. No path canonicalization.
class Tree {
    std::vector<std::unique_ptr<win_handle>> pins;
    fs::path path;
public:
    explicit Tree(const fs::path& name):path(name) {
        check_root(path);
        auto part=path.root_path();
        for(const auto& leaf:path.relative_path()) {
            part/=leaf;
            auto h=std::make_unique<win_handle>(CreateFileW(part.c_str(),
                // Attribute-only opens do not participate in delete-share checks.
                FILE_LIST_DIRECTORY|FILE_READ_ATTRIBUTES|READ_CONTROL,FILE_SHARE_READ|FILE_SHARE_WRITE,
                nullptr,OPEN_EXISTING,nofollow,nullptr));
            inspect(h->h,true,part==path);
            pins.push_back(std::move(h));
        }
        recheck();
    }
    void recheck() const {
        check_root(path);
        auto part=path.root_path();
        size_t index=0;
        for(const auto& leaf:path.relative_path()) {
            part/=leaf;
            win_handle now(CreateFileW(part.c_str(),FILE_LIST_DIRECTORY|FILE_READ_ATTRIBUTES|
                READ_CONTROL,FILE_SHARE_READ|FILE_SHARE_WRITE,nullptr,OPEN_EXISTING,nofollow,nullptr));
            inspect(now.h,true,part==path);
            BY_HANDLE_FILE_INFORMATION a{},b{};
            check(GetFileInformationByHandle(pins.at(index++)->h,&a) &&
                  GetFileInformationByHandle(now.h,&b) &&
                  a.dwVolumeSerialNumber==b.dwVolumeSerialNumber &&
                  a.nFileIndexHigh==b.nFileIndexHigh && a.nFileIndexLow==b.nFileIndexLow,
                  "directory identity changed");
        }
    }
};

class Pending {
    win_handle file;
    bool published=false;
public:
    explicit Pending(const fs::path& name):file(CreateFileW(name.c_str(),
        GENERIC_READ|GENERIC_WRITE|DELETE,0,attributes(false),CREATE_NEW,
        FILE_FLAG_OPEN_REPARSE_POINT|FILE_FLAG_WRITE_THROUGH,nullptr)) {}
    ~Pending() {
        if(!published) {
            FILE_DISPOSITION_INFO drop{TRUE};
            if(!SetFileInformationByHandle(file.h,FileDispositionInfo,&drop,sizeof drop))
                std::terminate(); // cannot claim clean rollback
        }
    }
    void write(const string& data) {
        inspect(file.h,false);
        check(data.size()<=65536,"stage bound");
        DWORD n=0;
        check(WriteFile(file.h,data.data(),static_cast<DWORD>(data.size()),&n,nullptr) &&
              n==data.size() && FlushFileBuffers(file.h),"stage write");
    }
    string read() {
        inspect(file.h,false);
        LARGE_INTEGER zero{}, size{};
        check(GetFileSizeEx(file.h,&size) && size.QuadPart>=0 && size.QuadPart<=65536 &&
              SetFilePointerEx(file.h,zero,nullptr,FILE_BEGIN),"stage size");
        string bytes(static_cast<size_t>(size.QuadPart),0);
        DWORD n=0;
        check(ReadFile(file.h,bytes.data(),static_cast<DWORD>(bytes.size()),&n,nullptr)
              && n==bytes.size(),"stage read");
        return bytes;
    }
    void commit(const fs::path& dest) {
        inspect(file.h,false);
        auto bytes=dest.native().size()*sizeof(wchar_t);
        check(bytes<32768,"destination length");
        std::vector<unsigned char> buf(sizeof(FILE_RENAME_INFO)+bytes,0);
        auto info=reinterpret_cast<FILE_RENAME_INFO*>(buf.data());
        info->ReplaceIfExists=FALSE;
        info->RootDirectory=nullptr;
        info->FileNameLength=static_cast<DWORD>(bytes);
        std::memcpy(info->FileName,dest.c_str(),bytes);
        check(SetFileInformationByHandle(file.h,FileRenameInfo,info,
              static_cast<DWORD>(buf.size())),"publish refused");
        published=true;
    }
};

// The only output is a non-executable receipt. No process launch.
inline void publish(const fs::path& root
#ifdef STAGE_TEST
                    ,void (*beforeCommit)(const fs::path&)=nullptr
#endif
                    ) {
    Tree base(root);
    const auto sdk=root/"provider", work=root/"private", out=root/"output";
    Tree inputs(sdk), scratch(work), destination(out);
    const string a=read_file(sdk/"async.rmi",65536);
    const string b=read_file(sdk/"contract.json",65536);
    const string expected=receipt(a,b);
    Pending rmi(work/"async.rmi"), policy(work/"contract.json");
    rmi.write(a);
    policy.write(b);
    const auto actual=receipt(rmi.read(),policy.read());
    check(actual==expected,"snapshot mismatch");
    Pending result(work/("receipt-"+generation_id()));
    result.write(actual);
#ifdef STAGE_TEST
    if(beforeCommit) beforeCommit(root);
#endif
    check(result.read()==expected && receipt(rmi.read(),policy.read())==expected,
          "publication mismatch");
    base.recheck();
    inputs.recheck();
    scratch.recheck();
    check(read_file(sdk/"async.rmi",65536)==a && read_file(sdk/"contract.json",65536)==b,
          "source changed");
    destination.recheck();
    result.commit(out/"review.txt");
}
}
