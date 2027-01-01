// Test-only adapter for the portable Runelle entry. No filesystem publication.
// The sole network destination is the fixture's IPv4 loopback listener.
#include "runtime-transport.hpp"
#include <ctime>
#include <iostream>
#include <fstream>
#include <iterator>

extern "C" int64_t rn_snapshot_allowed(uint64_t,uint64_t,int64_t);
extern "C" int64_t rn_registry(int64_t mode,uint64_t,uint64_t,uint64_t,
                               uint64_t,uint64_t port) noexcept {
    try {
        rn::check(mode==3,"expected loopback test mode");
        std::string digits;
        rn::check(r6_len(port)<=5,"invalid port");
        for (uint64_t i=0;i<r6_len(port);++i) {
            auto ch=r6_get8(port,i);
            rn::check(ch>='0' && ch<='9',"invalid port");
            digits+=static_cast<char>(ch);
        }
        rn::check(rn::decimal(digits)<=65535,"invalid port");
        const auto base="https://127.0.0.1:"+digits+"/v1/packages/math/";
        std::ifstream file("math.pem",std::ios::binary);
        const std::string pem((std::istreambuf_iterator<char>(file)),{});
        rn::publisher pub(pem);
        rn::begin_downloads();
        const auto row=rn::resolve(rn::get(base+"signed-index",256*1024,true),pub,"math","1.0.0");
        rn::check(rn_snapshot_fresh(row.expires,std::time(nullptr)),"expired");
        // Fixed prior serial in this test only. No persistent rollback state.
        rn::check(rn_snapshot_allowed(2,row.serial,0),"rollback");
        const auto files=rn::authenticate(row,pub,"math",rn::get(base+"1.0.0/archive",row.size,true));
        rn::check(files.size()==2 && files[0].first=="lib.runelle" &&
            files[0].second=="module math\nexport fn answer() -> i64 { return 42 }\n","fixture mismatch");
        std::cout<<"verified\n";
        return 0;
    } catch (const std::exception& error) {
        std::cerr<<error.what()<<"\n";
        return 1;
    }
}
