#pragma once
#include "../../../tools/stage6/native/graph-digest.hpp"
#include <stdexcept>

namespace stage {
using std::string;
inline void check(bool ok, const char* why) {
    if (!ok) throw std::runtime_error(why);
}

// Independent compiled pins. No user-supplied receipt or target override.
inline string receipt(const string& rmi, const string& policy) {
    auto a = graph_digest::sha256(rmi);
    auto b = graph_digest::sha256(policy);
    check(a == "8562aef01a625c4b0409afa964fe468b9808464b9a54af1d3baccada94cdec6d",
          "unexpected interface");
    check(b == "c8a4193f59234446c701c5982c487373ece3ecf3c1604a4b62b2d8b7e31679fb",
          "unexpected policy");
    return "review-only win64-coff msft-x64 checked=false\n" + a + "  async.rmi\n" +
           b + "  contract.json\n";
}
}
