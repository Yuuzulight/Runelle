#pragma once
#include "bundle.hpp"
#include "semver.hpp"
#include <openssl/pem.h>
#include <cstdint>
#include <memory>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

extern "C" {
uint64_t r6_alloc(uint64_t);
int64_t r6_set8(uint64_t,uint64_t,int64_t);
int64_t r6_free(uint64_t);
uint64_t rn_positive_decimal(uint64_t);
int64_t rn_snapshot_fresh(uint64_t,int64_t);
int64_t rn_archive_size_allowed(uint64_t);
}

namespace rn {
inline void check(bool ok, const char* reason) {
    if (!ok) throw std::runtime_error(reason);
}

inline uint64_t decimal(const std::string& text) {
    // Bound the copy before allocating. Release the borrowed field even on
    // invalid input, before translating the native sentinel into an error.
    check(text.size()<=20, "bad positive decimal");
    const auto field=r6_alloc(text.size());
    check(field!=0,"metadata allocation");
    for (size_t j=0;j<text.size();++j) r6_set8(field,j,static_cast<unsigned char>(text[j]));
    const auto n=rn_positive_decimal(field);
    r6_free(field);
    check(n!=0, "bad positive decimal");
    return n;
}

inline std::string unhex(const std::string& s, size_t bytes) {
    const std::string digits = "0123456789abcdef";
    check(s.size()==2*bytes, "hex length");
    std::string out(bytes,'\0');
    for (size_t j = 0; j < bytes; ++j) {
        size_t hi = digits.find(s[2*j]), lo = digits.find(s[2*j+1]);
        check(hi < 16 && lo < 16, "hex encoding");
        out[j] = static_cast<char>(hi*16+lo);
    }
    return out;
}

struct publisher {
    std::unique_ptr<EVP_PKEY, decltype(&EVP_PKEY_free)> key{nullptr, EVP_PKEY_free};
    std::string fingerprint;
    explicit publisher(const std::string& pem) {
        std::unique_ptr<BIO,decltype(&BIO_free)> bio(BIO_new_mem_buf(pem.data(),pem.size()),BIO_free);
        check(bio && pem.rfind("-----BEGIN PUBLIC KEY-----",0)==0, "publisher PEM");
        key.reset(PEM_read_bio_PUBKEY(bio.get(),nullptr,nullptr,nullptr));
        check(key && EVP_PKEY_is_a(key.get(),"ED25519") && BIO_ctrl_pending(bio.get())==0, "publisher key");
        unsigned char raw[32];
        size_t size = sizeof raw;
        check(EVP_PKEY_get_raw_public_key(key.get(),raw,&size)==1 && size==sizeof raw, "publisher public bytes");
        fingerprint = sha256(std::string(reinterpret_cast<char*>(raw),size));
    }
    void verify(const std::string& msg, const std::string& hex) const {
        const auto sig = unhex(hex,64);
        std::unique_ptr<EVP_MD_CTX,decltype(&EVP_MD_CTX_free)> ctx(EVP_MD_CTX_new(),EVP_MD_CTX_free);
        check(ctx && EVP_DigestVerifyInit(ctx.get(),nullptr,nullptr,nullptr,key.get())==1 &&
              EVP_DigestVerify(ctx.get(),reinterpret_cast<const unsigned char*>(sig.data()),sig.size(),
                  reinterpret_cast<const unsigned char*>(msg.data()),msg.size())==1, "publisher signature");
    }
};

inline std::vector<std::string> fields(const std::string& line, size_t count) {
    std::istringstream in(line);
    std::vector<std::string> result;
    std::string word;
    while (std::getline(in,word,' ')) {
        check(!word.empty() && word.size()<=512 && result.size()<count, "field length");
        for (unsigned char ch: word) check(ch>=33 && ch<=126,"field encoding");
        result.push_back(word);
    }
    check(result.size()==count && line.back()!=' ', "field count");
    return result;
}

struct selection {
    uint64_t serial, expires, size;
    std::string version, digest, signature;
};

// First line signs the exact remaining bytes, including all final LFs.
// Authenticate the snapshot before using any row for resolution or requests.
inline std::vector<selection> catalog(const std::string& bytes, const publisher& pub,
                                      const std::string& name) {
    check(bytes.size()>129 && bytes[128]=='\n' && bytes.back()=='\n',"manifest envelope");
    pub.verify(bytes.substr(129),bytes.substr(0,128));
    std::istringstream input(bytes.substr(129));
    std::string line;
    std::getline(input,line);
    auto h = fields(line,4);
    check(h[0]=="runelle-index/v1" && h[1]==name, "manifest identity");
    const auto serial=decimal(h[2]), expires=decimal(h[3]);
    std::vector<selection> result;
    std::string previous;
    size_t rows = 0;
    while (std::getline(input,line)) {
        auto row = fields(line,4);
        check(++rows<=512 && valid_version(row[0]) &&
              (previous.empty() || compare_versions(previous,row[0])<0), "ambiguous or unordered version");
        previous = row[0];
        auto n = decimal(row[1]);
        check(rn_archive_size_allowed(n),"archive too large");
        unhex(row[2],32);
        unhex(row[3],64);
        result.push_back({serial,expires,n,row[0],row[2],row[3]});
    }
    check(!result.empty(),"empty catalog");
    return result;
}

inline selection resolve(const std::string& bytes, const publisher& pub,
                         const std::string& name, const std::string& range) {
    auto rows=catalog(bytes,pub,name);
    for (auto it=rows.rbegin();it!=rows.rend();++it)
        if (matches(it->version,range)) return *it;
    throw std::runtime_error("no matching version");
}

inline auto authenticate(const selection& selected, const publisher& pub,
                         const std::string& name, const std::string& archive) {
    check(archive.size()==selected.size && sha256(archive)==selected.digest,"archive integrity");
    pub.verify(archive,selected.signature);
    return decode_bundle(archive,name,selected.version);
}
} // namespace rn
