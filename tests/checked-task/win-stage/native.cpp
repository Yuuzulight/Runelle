#define STAGE_TEST
#include "staging.hpp"
#include <iostream>
#include <fstream>
#include <iterator>

using namespace stage;

static string fixture(const fs::path& path) {
    std::ifstream f(path,std::ios::binary);
    check(f.good(),"fixture");
    return string(std::istreambuf_iterator<char>(f),std::istreambuf_iterator<char>());
}

static void competitor(const fs::path& root) {
    save(root/"output/review.txt","winner");
}

static void locks(const fs::path& root) {
    // Deterministically interleave the losing operations after validation.
    auto before=root/"output", after=root/"moved";
    // If the OS allows the move, insert an equally private replacement.
    // The component must detect the changed directory identity before commit.
    if(MoveFileW(before.c_str(),after.c_str())) create_dir(before);
    HANDLE h=CreateFileW((root/"private/async.rmi").c_str(),GENERIC_WRITE,
        FILE_SHARE_READ|FILE_SHARE_WRITE|FILE_SHARE_DELETE,nullptr,OPEN_EXISTING,
        FILE_FLAG_OPEN_REPARSE_POINT,nullptr);
    check(h==INVALID_HANDLE_VALUE && GetLastError()==ERROR_SHARING_VIOLATION,"stage mutable");
}

static void change(const fs::path& root) {
    auto p=root/"provider/contract.json";
    check(DeleteFileW(p.c_str()),"fixture removal");
    save(p,"late edit");
}

int wmain(int argc,wchar_t** argv) {
    try {
        check(argc==3 || argc==5,"args");
        fs::path root=argv[1];
        std::wstring mode=argv[2];
        if(mode==L"setup") {
            check(argc==5,"setup");
            create_dir(root);
            for(auto name:{"provider","private","output"}) create_dir(root/name);
            save(root/"provider/async.rmi",fixture(argv[3]));
            save(root/"provider/contract.json",fixture(argv[4]));
        } else if(mode==L"untrusted") {
            auto path=root/"provider";
            auto old=root/"trusted";
            check(MoveFileW(path.c_str(),old.c_str()) && CreateDirectoryW(path.c_str(),nullptr),
                  "fixture unprotected directory");
            for(auto name:{"async.rmi","contract.json"}) save(path/name,read_file(old/name,65536));
        } else {
            publish(root,mode==L"late" ? competitor : mode==L"locks" ? locks :
                         mode==L"change" ? change : nullptr);
            check(read_file(root/"output/review.txt",65536)==
                  receipt(read_file(root/"provider/async.rmi",65536),
                          read_file(root/"provider/contract.json",65536)),"result");
        }
        return 0;
    } catch(const std::exception& e) {
        std::cerr<<e.what()<<"\n";
        return 2;
    }
}
