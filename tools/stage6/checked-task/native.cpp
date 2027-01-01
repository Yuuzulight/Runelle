// Trusted local review launcher. Native rc6-task alone checks source and roles.
#include "../native/graph-digest.hpp"
#include <algorithm>
#include <cerrno>
#include <filesystem>
#include <iostream>
#include <map>
#include <stdexcept>
#include <vector>
#include <fcntl.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>
#if !defined(__linux__) || !defined(__x86_64__)
#error Linux x64 only
#endif

namespace fs = std::filesystem;
using namespace std;
using graph_digest::sha256;
using Pins = map<string,string>;
using Args = vector<string>;
struct Profile { string anchor; Pins files,tools,system; };
#include "pins.hpp"

void require(bool ok, const string& message) {
    if (!ok) throw runtime_error(message);
}

struct File {
    int fd;
    explicit File(int n): fd(n) { require(fd>=0,"file open failed"); }
    File(const File&)=delete;
    ~File() { if(fd>=0) close(fd); }
};

string readFile(fs::path p, size_t limit=8<<20) {
    p=fs::absolute(p);
    File dir(open("/",O_DIRECTORY|O_RDONLY|O_CLOEXEC));
    for (const auto& part:p.parent_path().relative_path()) {
        require(part!="..","parent path");
        int next=openat(dir.fd,part.c_str(),O_DIRECTORY|O_NOFOLLOW|O_RDONLY|O_CLOEXEC);
        require(next>=0,"directory redirection");
        close(dir.fd);
        dir.fd=next;
    }
    File f(openat(dir.fd,p.filename().c_str(),O_RDONLY|O_NONBLOCK|O_CLOEXEC|O_NOFOLLOW));
    struct stat st{};
    require(!fstat(f.fd,&st) && S_ISREG(st.st_mode) && st.st_nlink==1 &&
            size_t(st.st_size)<=limit,"expected bounded unique regular file");
    string data(st.st_size,0);
    size_t at=0;
    while(at<data.size()) {
        auto n=read(f.fd,data.data()+at,data.size()-at);
        if(n<0 && errno==EINTR) continue;
        require(n>0,"short read");
        at+=n;
    }
    char extra;
    require(read(f.fd,&extra,1)==0,"input changed");
    return data;
}

void createFile(const fs::path& p,const string& data,mode_t mode) {
    File f(open(p.c_str(),O_WRONLY|O_CREAT|O_EXCL|O_CLOEXEC|O_NOFOLLOW,0600));
    try {
        for(size_t at=0;at<data.size();) {
            auto n=write(f.fd,data.data()+at,data.size()-at);
            if(n<0 && errno==EINTR) continue;
            require(n>0,"short write");
            at+=n;
        }
        require(!fchmod(f.fd,mode),"file mode");
        int rc=close(f.fd);
        f.fd=-1;
        require(rc==0,"file close");
    } catch(...) { unlink(p.c_str()); throw; }
}

struct Scratch {
    fs::path path;
    Scratch() {
        char pattern[]="/tmp/r6-profile-XXXXXX";
        require(mkdtemp(pattern),"private directory");
        path=pattern;
    }
    ~Scratch() { error_code ec; fs::remove_all(path,ec); }
};

void inventory(const fs::path& bin,const fs::path& profile,const Profile& pins) {
    const auto& [anchor,filesPins,toolsPins,systemPins]=pins;
    require(sha256(readFile(profile/"contract.json"))==anchor,"contract mismatch");
    require(size_t(distance(fs::directory_iterator(profile),fs::directory_iterator{}))
             ==filesPins.size()+1,"profile inventory");
    for(auto& [name,pin]:toolsPins)
        require(sha256(readFile(bin/name))==pin,name);
    for(auto& [name,pin]:systemPins)
        require(sha256(readFile(fs::canonical(fs::path("/usr/bin")/name)))==pin,name);
}

// No shell, user-supplied tool paths or inherited compiler/linker options.
int launch(const fs::path& root,Args args,const string& capture="",bool timed=true) {
    vector<char*> av;
    for(auto& s:args) av.push_back(s.data());
    av.push_back(nullptr);
    Args environment={"PATH=/usr/bin:/bin","LC_ALL=C","HOME="+root.string(),"TMPDIR="+root.string()};
    vector<char*> env;
    for(auto& s:environment) env.push_back(s.data());
    env.push_back(nullptr);
    auto pid=fork();
    require(pid>=0,"process creation");
    if(pid==0) {
        if(chdir(root.c_str())) _exit(126);
        if(!capture.empty()) {
            int fd=open(capture.c_str(),O_WRONLY|O_CREAT|O_EXCL,0600);
            if(fd<0 || dup2(fd,1)<0) _exit(126);
            if(fd!=1) close(fd);
        }
        if(timed) alarm(20);
        execve(av[0],av.data(),env.data());
        _exit(127);
    }
    int status=0;
    while(waitpid(pid,&status,0)<0) if(errno!=EINTR) throw runtime_error("process wait");
    require(WIFEXITED(status),"process did not exit normally");
    return WEXITSTATUS(status);
}

struct Record {
    string contract,source,object,image,step,cleanup;
    vector<unsigned> offsets;
    void bind(const string& input,const string& proof,bool socket) {
        source=sha256(input);
        size_t at=0;
        while(true) {
            require(at+2<=proof.size(),"missing site proof");
            unsigned offset=(unsigned char)proof[at]+256u*(unsigned char)proof[at+1];
            at+=2;
            if(offset==65535) break;
            require(offsets.size()<67 && (offsets.empty() || offset>offsets.back()),"site order");
            const char* word=offsets.empty()?"task_step":offsets.size()==1?"task_cleanup":
                !socket?"loop_add":offsets.size()==2?"open_udp_local_v2":"loop_add_socket_v2";
            require(input.compare(offset,string(word).size(),word)==0,"site identity");
            offsets.push_back(offset);
        }
        auto end=proof.find('\n',at);
        require((socket?offsets.size()==4:offsets.size()>=3) && end!=string::npos && end>at && end+2<proof.size() &&
                proof.find('\n',end+1)==proof.size()-1,"role proof");
        step=proof.substr(at,end-at);
        cleanup=proof.substr(end+1,proof.size()-end-2);
        require(step!=cleanup,"role reuse");
    }
};

int checked(const fs::path& bin,Args args) {
    const auto kit=bin.parent_path();

    require(args.size()>=4 && count(args.begin(),args.end(),"--task-profile")==1,"profile selection");
    auto it=find(args.begin()+1,args.end(),"--task-profile");
    require(it!=args.end() && next(it)!=args.end() && profiles.count(*next(it)),"profile selection");
    const auto& pins=profiles.at(*next(it));
    const auto& filesPins=pins.files;
    const auto& anchor=pins.anchor;
    const auto profile=kit/"profiles"/ *next(it);
    bool socket=*next(it)=="checked-task-socket-v2";
    args.erase(it,it+2);
    const string& cmd=args[0];
    require(!args[1].empty() && args[1][0]!='-' &&
            (((cmd=="check" || cmd=="run") && args.size()==2) ||
             (cmd=="build" && args.size()==4 && args[2]=="--emit-exe" && !args[3].empty() &&
              args[3][0]!='-')),"unsupported command or override");
    fs::path dest;
    if(cmd=="build") {
        dest=fs::absolute(args[3]).lexically_normal();
        require(fs::canonical(dest.parent_path())==dest.parent_path() &&
                *dest.lexically_relative(kit).begin()==".." &&
                fs::symlink_status(dest).type()==fs::file_type::not_found,"new output outside kit required");
    }
    inventory(bin,profile,pins);
    auto source=readFile(args[1],32768);
    Scratch scratch;
    const auto& root=scratch.path;
    for(auto& [name,pin]:filesPins) {
        auto data=readFile(profile/name);
        require(sha256(data)==pin,name);
        createFile(root/name,data,name=="rc6-task"?0500:0400);
    }
    createFile(root/"input.runelle",source,0400);
    int rc=launch(root,socket?Args{"./rc6-task","--tv2","input.runelle","--import-rmi","reactor.rmi",
                       "--import-rmi","owned.rmi","-o","client.o"}:Args{"./rc6-task","--tv1","input.runelle","--import-rmi","pool.rmi",
                       "--import-rmi","reactor.rmi","--import-rmi","async.rmi","-o","client.o"},"proof");
    if(rc) {
        require(rc!=126 && rc!=127,"compiler unavailable");
        cerr<<profile.filename().string()<<": admission refused\n";
        return 2;
    }
    Record record;
    record.contract=anchor;
    const auto proof=readFile(root/"proof",32768);
    record.bind(source,proof,socket);
    record.object=sha256(readFile(root/"client.o"));
    auto validate=[&]() {
        inventory(bin,profile,pins);
        require(record.contract==anchor && readFile(root/"proof",32768)==proof &&
                sha256(readFile(root/"input.runelle",32768))==record.source &&
                sha256(readFile(root/"client.o"))==record.object,"caller identity");
        for(auto& [name,pin]:filesPins)
            require(sha256(readFile(profile/name))==pin && sha256(readFile(root/name))==pin,name);
    };
    validate();
    if(cmd=="check") return 0;
    require(launch(root,socket?Args{"/usr/bin/cc","runtime.o","client.o","reactor.o","owned.o",
                        "consume.o","-Wl,--wrap=loop_add_socket_v2,-z,noexecstack","-Wl,--build-id=none","-o","image"}:
                        Args{"/usr/bin/cc","runtime.o","client.o","pool.o","reactor.o","async.o",
                        "-Wl,-z,noexecstack","-Wl,--build-id=none","-o","image"})==0,"link failed");
    auto image=readFile(root/"image");
    record.image=sha256(image);
    validate();
    require(record.image==sha256(readFile(root/"image")),"linked identity");
    if(cmd=="run") return launch(root,{"./image"},"",false);
    createFile(dest,image,0700);
    return 0;
}

int main(int argc,char** argv) try {
    auto bin=fs::read_symlink("/proc/self/exe").parent_path();
    Args args(argv+1,argv+argc);
    for(const auto& a:args) {
        if(a=="--") break;
        if(a.rfind("--task-profile",0)==0) return checked(bin,args);
    }
    auto original=bin/"runelle2.base";
    argv[0]=const_cast<char*>(original.c_str());
    execv(argv[0],argv);
    throw runtime_error("legacy launcher unavailable");
} catch(const exception& e) {
    cerr<<"checked-task-v1: "<<e.what()<<'\n';
    return 1;
}
