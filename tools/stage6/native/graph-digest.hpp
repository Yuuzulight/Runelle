#pragma once
#include <array>
#include <cstdint>
#include <string>

namespace graph_digest {
using std::array;
using std::string;
// FIPS 180-4 SHA-256 for content cache keys. The input is a file snapshot,
// never a command-line argument to an external hashing utility.
inline string sha256(string bytes) {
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

}
