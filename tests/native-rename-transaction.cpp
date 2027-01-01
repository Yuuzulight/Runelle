// Linux acceptance client only. No input paths and no server write methods.
// Run inside the disposable container built by native-rename-transaction.py.
#include "../tools/stage6/native/json.hpp"
#include <dirent.h>
#include <fcntl.h>
#include <signal.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <sys/xattr.h>
#include <unistd.h>
#include <iostream>
#include <set>

using namespace std;
using Files = map<string,string>;
using Versions = map<string,int>;
const Files initial{
    {"leaf.runelle","module prices\r\nexport fn charge(x: i64) -> i64 { return x }\r\n"},
    {"mid.runelle","module rates\r\nimport prices\r\nexport fn total(x: i64) -> i64 { /* 🌙 */ return charge(x) + charge(x) }\r\n"},
    {"app.runelle","program\nimport rates\nfn main() -> i64 { return total(1i64) }\n"},
    {"other.runelle","module other\nexport fn charge(x: i64) -> i64 { return x }\n"}
};
const Versions versions{{"leaf.runelle",3},{"mid.runelle",7},{"app.runelle",5},{"other.runelle",1}};

void check(bool ok, const char *what) {
    if (!ok) throw runtime_error(what);
}
struct FD {
    int fd;
    explicit FD(int n):fd(n) { check(n>=0,"open"); }
    ~FD() { close(fd); }
    FD(const FD&)=delete;
    operator int() const { return fd; }
};
void put(int fd, const string& data) {
    size_t i=0;
    while (i<data.size()) {
        auto n=write(fd,data.data()+i,data.size()-i);
        check(n>0,"write");
        i+=n;
    }
}
string get(int fd, size_t limit) {
    string result;
    char block[4096];
    for (;;) {
        auto n=read(fd,block,sizeof block);
        check(n>=0 && result.size()+n<=limit,"read");
        if (!n) return result;
        result.append(block,n);
    }
}

struct Image {
    ino_t dir;
    Files files;
    map<string,ino_t> ids;
    map<string,pair<long,long>> changes;
    bool operator==(const Image& b) const {
        return dir==b.dir && files==b.files && ids==b.ids && changes==b.changes;
    }
};

constexpr int directory=O_DIRECTORY|O_RDONLY|O_NOFOLLOW|O_CLOEXEC;
struct stat metadata(int fd, mode_t mode) {
    struct stat st{};
    check(!fstat(fd,&st) && st.st_mode==mode && st.st_uid==getuid() &&
          st.st_gid==getgid() && flistxattr(fd,nullptr,0)==0,"unsupported metadata");
    return st;
}
Image inspect(int root, const char *name) {
    FD dir(openat(root,name,directory));
    Image state{};
    state.dir=metadata(dir,S_IFDIR|0700).st_ino;
    DIR *entries=fdopendir(dup(dir));
    check(entries,"directory");
    set<string> members;
    errno=0;
    while (auto ent=readdir(entries)) members.insert(ent->d_name);
    int error=errno;
    closedir(entries);
    check(!error && members.size()==initial.size()+2,"workspace inventory");
    for (auto &[file,_]:initial) {
        check(members.count(file),"unexpected path");
        FD f(openat(dir,file.c_str(),O_RDONLY|O_NOFOLLOW|O_NONBLOCK|O_CLOEXEC));
        auto st=metadata(f,S_IFREG|0600);
        check(st.st_nlink==1,"linked file");
        state.ids[file]=st.st_ino;
        state.changes[file]={st.st_ctim.tv_sec,st.st_ctim.tv_nsec};
        state.files[file]=get(f,65536);
    }
    return state;
}
void create(int root,const char *name,const Files& files,bool interrupt=false) {
    check(!mkdirat(root,name,0700),"exclusive directory");
    FD dir(openat(root,name,directory));
    for (auto &[file,data]:files) {
        check(initial.count(file),"unsupported path");
        FD f(openat(dir,file.c_str(),O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW|O_CLOEXEC,0600));
        put(f,data);
        check(!fsync(f),"sync file");
        if (interrupt && file=="leaf.runelle") throw runtime_error("stage fault");
    }
    check(!fsync(dir),"sync directory");
}
string uri(const string& base,const string& file) { return "file://"+base+"/live/"+file; }
string frame(const J& msg) {
    auto data=msg.dump();
    return "Content-Length: "+to_string(data.size())+"\r\n\r\n"+data;
}
J position(int line,int col) { return J{{"line",line},{"character",col}}; }
J preview(const string& base,const Image& image) {
    J caps=J::object(), v=J::object();
    caps["workspace"]["workspaceEdit"]["documentChanges"]=true;
    string request=frame(J{{"jsonrpc","2.0"},{"method","initialize"},{"id",0},
                           {"params",J{{"capabilities",caps}}}});
    for (auto &[file,text]:image.files) {
        auto key=uri(base,file);
        v[key]=versions.at(file);
        J doc{{"uri",key},{"version",v[key]},{"text",text}};
        request+=frame(J{{"jsonrpc","2.0"},{"method","textDocument/didOpen"},
                         {"params",J{{"textDocument",doc}}}});
    }
    J params{{"textDocument",J{{"uri",uri(base,"leaf.runelle")},{"version",3}}},
             {"position",position(1,10)},{"openVersions",v},{"newName","bill"}};
    request+=frame(J{{"jsonrpc","2.0"},{"method","textDocument/rename"},{"params",params},{"id",1}});
    request+=frame(J{{"jsonrpc","2.0"},{"method","shutdown"},{"id",2}});
    request+=frame(J{{"jsonrpc","2.0"},{"method","exit"}});
    int in[2],out[2];
    check(request.size()<4096 && !pipe2(in,O_CLOEXEC) && !pipe2(out,O_CLOEXEC),"pipe");
    auto pid=fork();
    check(pid>=0,"fork server");
    if (!pid) {
        if (dup2(in[0],0)<0 || dup2(out[1],1)<0) _exit(126);
        execl("/tools/bin/runelle2-lsp-core","runelle2-lsp-core","--stdio","--open-module-rename",nullptr);
        _exit(127);
    }
    close(in[0]); close(out[1]);
    put(in[1],request);
    close(in[1]);
    auto data=get(out[0],65536);
    close(out[0]);
    int status;
    check(waitpid(pid,&status,0)==pid && status==0,"server failed");
    J result;
    for (int i=0;i<3;++i) {
        auto end=data.find("\r\n\r\n");
        check(end!=string::npos && end>=17 && data.substr(0,16)=="Content-Length: ","frame");
        size_t length=0;
        auto parsed=from_chars(data.data()+16,data.data()+end,length);
        check(parsed.ec==errc() && parsed.ptr==data.data()+end && length<=data.size()-end-4,"length");
        J response=J::parse(data.substr(end+4,length));
        data.erase(0,end+4+length);
        check(response["id"].integer()==i && response.obj.count("result") &&
              !response.obj.count("error") && response["jsonrpc"].str=="2.0","protocol");
        if (i==1) result=response["result"];
    }
    check(data.empty(),"extra frames");
    return result;
}

// Independent fixture oracle. Only these three spans may change, even if
// the server supplies an otherwise well-formed additional edit or URI.
J at(const string& source,size_t offset) {
    int line=0,col=0;
    for (size_t i=0;i<offset;) {
        auto cp=runelle_json::scalar(source,i);
        if (cp=='\n') { ++line; col=0; }
        else col+=cp>65535 ? 2 : 1;
    }
    return position(line,col);
}
Files validate(const string& base,const J& edit,const Versions& current) {
    check(current==versions,"stale workspace");
    map<string, vector<size_t>> offsets;
    J expected=J::array();
    for (string file:{"leaf.runelle","mid.runelle"}) {
        auto& src=initial.at(file);
        J edits=J::array();
        auto& spans=offsets[file];
        for (size_t i=src.find("charge");i!=string::npos;i=src.find("charge",i+6)) {
            spans.push_back(i);
            J range{{"start",at(src,i)},{"end",at(src,i+6)}};
            edits.arr.emplace_back(J{{"range",range},{"newText","bill"}});
        }
        J doc{{"uri",uri(base,file)},{"version",current.at(file)}};
        expected.arr.emplace_back(J{{"textDocument",doc},{"edits",edits}});

    }
    check(edit.dump()==J{{"documentChanges",expected}}.dump(),"unexpected preview");
    // No workspace path is derived from response text. Map the verified
    // UTF-16 ranges back to their original UTF-8 offsets, then edit backwards.
    Files next=initial;
    size_t row=0;
    for (const auto& [file, spans]:offsets) {
        const auto& edits=edit["documentChanges"].arr.at(row++)["edits"].arr;
        for (size_t i=spans.size();i>0;--i)
            next.at(file).replace(spans[i-1],6,edits.at(i-1)["newText"].str);
    }
    return next;
}

bool exchange(int root) {
    return renameat2(root,"live",root,"stage",RENAME_EXCHANGE)==0;
}

// The supervisor retains both identities and takes responsibility for
// rollback until the worker has exited cleanly and both trees verify.
bool publish(int root,const Image& old,const Image& next,const Versions& live,const string& fault) {
    auto pid=fork();
    check(pid>=0,"fork worker");
    if (!pid) {
        try {
            if (live!=versions || !(inspect(root,"live")==old) || !(inspect(root,"stage")==next))
                _exit(10);
            if (fault=="kill-before") kill(getpid(),SIGKILL);
            if (!exchange(root)) _exit(11);
            if (fault=="kill-after") kill(getpid(),SIGKILL);
            if (fault=="post-fault" || fsync(root)) _exit(12);
            _exit(0);
        } catch (...) { _exit(13); }
    }
    int status;
    check(waitpid(pid,&status,0)==pid,"wait worker");
    if (fault=="kill-before" || fault=="kill-after")
        check(WIFSIGNALED(status) && WTERMSIG(status)==SIGKILL,"missing worker death");
    if (fault=="post-fault")
        check(WIFEXITED(status) && WEXITSTATUS(status)==12,"missing post-publication fault");
    auto now=inspect(root,"live"), saved=inspect(root,"stage");
    if (now.dir==old.dir && saved.dir==next.dir) {
        // Refuse stale state without trying to restore over independent changes.
        check(WIFSIGNALED(status) || (WIFEXITED(status) && WEXITSTATUS(status)==10),"exchange failed");
        return false;
    }
    check(now==next && saved==old,"unexpected trees, recovery refused");
    if (status==0) return true;
    check(exchange(root) && !fsync(root) && inspect(root,"live")==old,"rollback failed");
    return false;
}

template<class F> void refuses(F attempt) {
    try { attempt(); }
    catch (const runtime_error&) { return; }
    throw runtime_error("unexpected acceptance");
}
void scenario(const string& fault) {
    char tmp[]="/tmp/rename-test-XXXXXX";
    check(mkdtemp(tmp),"private test workspace");
    FD root(open(tmp,directory));
    metadata(root,S_IFDIR|0700);
    check(!flock(root,LOCK_EX|LOCK_NB),"workspace lock");
    create(root,"live",initial);
    auto old=inspect(root,"live");
    J edit=preview(tmp,old);
    auto next=validate(tmp,edit,versions);
    check(inspect(root,"live")==old,"preview wrote files");
    if (fault=="invalid") {
        for (string kind:{"path","late-version","missing","duplicate","range","text","extra"}) {
            J bad=edit;
            auto& rows=bad["documentChanges"].arr;
            auto& last=rows.back();
            if (kind=="path") last["textDocument"]["uri"]=uri(tmp,"../outside.runelle");
            if (kind=="late-version") last["textDocument"]["version"]=6;
            if (kind=="range") last["edits"].arr.back()["range"]["start"]["character"]=36;
            if (kind=="text") last["edits"].arr.back()["newText"]="main";
            if (kind=="extra") bad["changes"]=J::object();
            if (kind=="missing") rows.pop_back();
            if (kind=="duplicate") rows.push_back(rows.front());
            refuses([&]{ validate(tmp,bad,versions); });
        }
        auto incomplete=versions;
        incomplete.erase("other.runelle");
        refuses([&]{ validate(tmp,edit,incomplete); });
        check(inspect(root,"live")==old,"invalid preview modified workspace");
        return;
    }
    if (fault=="stage-fault") {
        refuses([&]{ create(root,"stage",next,true); });
        check(inspect(root,"live")==old,"partial staging escaped");
        return;
    }
    create(root,"stage",next);
    auto staged=inspect(root,"stage");
    check(staged.files==next,"stage mismatch");
    if (fault=="symlink" || fault=="hardlink" || fault=="extra-file") {
        if (fault=="extra-file") check(!mkdirat(root,"stage/extra",0700),"unexpected directory");
        else {
            check(!unlinkat(root,"stage/mid.runelle",0),"remove fixture");
            if (fault=="symlink")
                check(!symlinkat("../live/mid.runelle",root,"stage/mid.runelle"),"symlink");
            else check(!linkat(root,"stage/leaf.runelle",root,"stage/mid.runelle",0),"hardlink");
        }
        refuses([&]{ publish(root,old,staged,versions,fault); });
        check(inspect(root,"live")==old,"unsafe stage escaped");
        return;
    }
    Versions live=versions;
    if (fault=="untouched-version") ++live["app.runelle"];
    if (fault=="stage-drift") {
        FD f(openat(root,"stage/leaf.runelle",O_WRONLY|O_NOFOLLOW|O_APPEND));
        put(f,"unexpected");
    }
    if (fault=="changed-bytes") {
        FD file(openat(root,"live/app.runelle",O_WRONLY|O_NOFOLLOW|O_APPEND));
        put(file,"\n");
    }
    if (fault=="same-bytes") {
        FD f(openat(root,"replacement",O_CREAT|O_EXCL|O_WRONLY,0600));
        put(f,initial.at("mid.runelle"));
        check(!renameat(root,"replacement",root,"live/mid.runelle"),"replace fixture");
    }
    auto before=inspect(root,"live"), priorStage=inspect(root,"stage");
    bool committed=publish(root,old,staged,live,fault);
    check(committed==(fault=="success"),"commit decision");
    check(inspect(root,"live")== (committed?staged:before),"unexpected live state");
    check(inspect(root,"stage")== (committed?old:priorStage),"unexpected backup state");
}

int main(int argc,char **argv) try {
    if (argc!=2 || string(argv[1])!="--disposable-workspace" || getuid()==0) return 2;
    umask(0077);
    for (string test:{"invalid","stage-fault","symlink","hardlink","extra-file",
                      "untouched-version","stage-drift","changed-bytes","same-bytes","kill-before",
                      "post-fault","kill-after","success"}) {
        scenario(test);
        cout<<"PASS "<<test<<endl;
    }
    return 0;
} catch (const exception& e) {
    cerr<<"transaction fixture failed: "<<e.what()<<endl;
    return 1;
}
