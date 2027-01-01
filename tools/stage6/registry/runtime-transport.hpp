#pragma once
// Stage-6 native TLS owns resolution, certificate/hostname verification,
// transport and close. Here we only frame one bounded HTTP/1.1 GET per stream.
#include "network-budget.hpp"
#include <cstdlib>
#include <string_view>
#include <chrono>

extern "C" {
uint64_t r6_alloc(uint64_t);
int64_t r6_free(uint64_t);
int64_t r6_set8(uint64_t,uint64_t,int64_t);
int64_t r6_get8(uint64_t,uint64_t);
uint64_t r6_len(uint64_t);
int64_t r6_net_begin(int64_t,uint64_t);
int64_t r6_net_end(void);
uint64_t r6_tls_connect(uint64_t,int64_t);
uint64_t r6_tls_read(uint64_t,int64_t);
int64_t r6_tls_write(uint64_t,uint64_t);
int64_t r6_tls_close(uint64_t);
}

namespace rn {
namespace wire {
using std::string;
using std::string_view;

struct buffer {
    uint64_t handle;
    explicit buffer(uint64_t h) : handle(h) { check(h!=0,"download rejected"); }
    explicit buffer(const string& s): buffer(r6_alloc(s.size())) {
        for (size_t i=0;i<s.size();++i) r6_set8(handle,i,static_cast<unsigned char>(s[i]));
    }
    buffer(const buffer&) = delete;
    ~buffer() { r6_free(handle); }
};

// Destroy the stream before ending the scope, including on parser errors.
struct network_budget {
    bool active = true;
    explicit network_budget(long ms) { check(r6_net_begin(ms,0)==0,"download rejected"); }
    void finish() {
        active=false;
        check(r6_net_end()==0,"download rejected");
    }
    network_budget(const network_budget&) = delete;
    ~network_budget() { if (active) r6_net_end(); }
};

struct stream {
    uint64_t handle;
    explicit stream(uint64_t h): handle(h) { check(h!=0,"download rejected"); }
    stream(const stream&) = delete;
    ~stream() { if (handle) r6_tls_close(handle); }
    void close() {
        auto rc=r6_tls_close(handle);
        handle=0;
        check(rc==0,"download rejected");
    }
};

inline size_t content_length(string_view headers,size_t limit) {
    constexpr auto error="download rejected";
    auto next=[&]() {
        auto n=headers.find("\r\n");
        check(n!=string_view::npos && n<=8192,error);
        auto line=headers.substr(0,n);
        headers.remove_prefix(n+2);
        for (unsigned char c: line) check(c>=32 && c<=126,error);
        return line;
    };
    check(next().substr(0,13)=="HTTP/1.1 200 ",error);
    size_t length=0;
    while (!headers.empty()) {
        auto line=next();
        auto sep=line.find(':');
        check(sep!=string_view::npos && sep!=0,error);
        string key(line.substr(0,sep));
        for (char& ch: key) {
            check(bundle_v1::alnum(ch) || ch=='-',error);
            if (ch>='A' && ch<='Z') ch+='a'-'A';
        }
        auto value=line.substr(sep+1);
        while (!value.empty() && value.front()==' ') value.remove_prefix(1);
        check(key!="transfer-encoding" && key!="content-encoding",error);
        if (key=="x-runelle-yanked") check(value=="false",error);
        if (key=="content-length") {
            check(!length,error);
            length=decimal(string(value));
            check(length<=limit,error);
        }
    }
    check(length!=0,error);
    return length;
}
} // namespace wire

inline std::string get(const std::string& url,size_t limit,bool test) {
    using namespace wire;
    using clock = std::chrono::steady_clock;
    constexpr size_t header_max=32768;
    constexpr auto error="download rejected";
    check(url.rfind("https://",0)==0,error);
    if (test) {
        auto path=std::getenv("SSL_CERT_FILE");
        check(path && *path,"requires SSL_CERT_FILE");
    }
    const auto slash=url.find('/',8);
    const auto authority=url.substr(8,slash-8);
    const auto colon=authority.find(':');
    buffer host(authority.substr(0,colon));
    const auto port=colon==string::npos ? 443 : decimal(authority.substr(colon+1));
    const auto ms=remaining_ms();
    const auto end=clock::now()+std::chrono::milliseconds(ms);
    network_budget budget(ms);
    stream tls(r6_tls_connect(host.handle,port));
    buffer request("GET "+url.substr(slash)+" HTTP/1.1\r\nHost: "+authority+
                   "\r\nConnection: close\r\nAccept-Encoding: identity\r\n\r\n");
    check(r6_tls_write(tls.handle,request.handle)==static_cast<int64_t>(r6_len(request.handle)),error);
    string data;
    size_t start=0,length=0;
    for (;;) {
        check(clock::now()<end,error);
        buffer chunk(r6_tls_read(tls.handle,16384));
        const auto n=r6_len(chunk.handle);
        if (!n) break;
        check(n<=limit+header_max-data.size(),error);
        auto off=data.size();
        data.resize(off+n);
        for (size_t j=0;j<n;++j) data[off+j]=static_cast<char>(r6_get8(chunk.handle,j));
        if (!start) {
            auto sep=data.find("\r\n\r\n",off>3 ? off-3 : 0);
            if (sep==string::npos) { check(data.size()<header_max,error); continue; }
            start=sep+4;
            check(start<=header_max,error);
            length=content_length(string_view(data).substr(0,sep+2),limit);
        }
        check(data.size()-start<=length,error);
    }
    tls.close();
    budget.finish();
    remaining_ms();
    check(start && data.size()-start==length && clock::now()<end,error);
    return data.substr(start);
}
} // namespace rn
