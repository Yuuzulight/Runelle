#include "bundle.hpp"
#include <algorithm>
#include <iostream>

using std::string;

static void check(bool ok, const char* what) {
    if (!ok) throw std::runtime_error(what);
}

static string file(const string& path, const string& data = "", const string& base64 = "") {
    return R"({"path":")" + path + R"(","sha256":")" + rn::sha256(data) +
           R"(","contentBase64":")" + base64 + R"("})";
}

static string bundle(const string& entries) {
    return R"({"format":"runelle-bundle/v1","name":"sample","version":"1.2.3","files":[)" +
           entries + "]}";
}

static void reject(const string& wire, const string& name = "sample", const string& version = "1.2.3") {
    try {
        rn::decode_bundle(wire, name, version);
    } catch (const std::runtime_error&) {
        return;
    }
    throw std::runtime_error("accepted invalid bundle: " + wire.substr(0, 512));
}

int main() {
    // Independent canonical values from tools/registry/registry-server.js.
    const string metadata = "name = sample\nversion = 1.2.3\n";
    const string manifest = file("runelle.pkg", metadata, "bmFtZSA9IHNhbXBsZQp2ZXJzaW9uID0gMS4yLjMK");
    const string binary("\0\xff", 2);
    const string src = file("src/demo", binary, "AP8=");
    const string good = bundle(manifest + "," + src + "," + file("src/empty"));
    check(rn::sha256(metadata) == "9ba34e5d4919b924d19fff4f70a98bb88f9e876a4d8d7e128e1da8562d4ae723",
          "unexpected SHA-256");
    auto files = rn::decode_bundle(good, "sample", "1.2.3");
    check(files.size() == 3 && files[0].second == metadata && files[1].second == binary &&
          files[2].second.empty(), "binary roundtrip failed");

    reject(good, "other");
    reject(good, "sample", "1.2.4");
    reject(good + "\n");
    reject(" " + good);
    reject(bundle(""));
    reject(bundle(src));
    reject(bundle(src + "," + manifest));
    reject(bundle(manifest + "," + manifest));
    reject(bundle(manifest + "," + src.substr(0, src.size()-1) + R"(,"type":"symlink"})"));
    reject(bundle(manifest + "," + src.substr(0, src.size()-1) + R"(,"path":"other"})"));
    reject(bundle(file("runelle.pkg", "name = phony\n", "bmFtZSA9IHBob255Cg==")));
    reject(bundle(file("runelle.pkg", "version = 1.2.4\n", "dmVyc2lvbiA9IDEuMi40Cg==")));
    reject(bundle(file("runelle.pkg", "name = sample\nname = sample\n", "bmFtZSA9IHNhbXBsZQpuYW1lID0gc2FtcGxlCg==")));
    reject(bundle(manifest + "," + file("src/demo", "other", "AP8=")));
    for (const auto* encoded : {"AP9=", "AP8", "AP8= ", "AP8=AAAA", "AP8!", "====", " AP8"})
        reject(bundle(manifest + "," + file("src/demo", binary, encoded)));

    auto reject_paths = [&](std::vector<string> paths) {
        paths.emplace_back("runelle.pkg");
        std::sort(paths.begin(), paths.end());
        string entries;
        for (const auto& path : paths) {
            if (!entries.empty()) entries += ',';
            entries += path == "runelle.pkg" ? manifest : file(path);
        }
        reject(bundle(entries));
    };
    for (const auto* path : {"", ".", "/root", "./a", "src/../x", "a//b", "a/", "a/.", "a/..",
                             "a/..\\b", "C:/a", "x:y", "x%2Fy", "target/bin", "x/.Git/config",
                             "node_modules/a", "a/CON.txt", "Nul", "a/lpt1", "a.", "a ", "a\nx",
                             "a\\u002fb", "RUNELLE.PKG", "runelle.pkg/file"})
        reject_paths({path});
    reject_paths({"A/file", "a/other"});
    reject_paths({"a", "a/b"});
    reject_paths({"A/b", "a"});
    reject_paths({string("a\0b", 3)});
    reject_paths({string(256, 'a')});
    reject_paths({string(255, 'a') + "/" + string(255, 'a') + "/z"});
    string deep = "z";
    for (int i = 0; i < 32; ++i) deep += "/z";
    reject_paths({deep});

    string entries = manifest;
    for (int n = 1000; n < 2023; ++n) entries += "," + file("x" + std::to_string(n));
    check(rn::decode_bundle(bundle(entries), "sample", "1.2.3").size() == 1024, "1024 files rejected");
    reject(bundle(entries + "," + file("z")));
    reject(string(16 * 1024 * 1024 + 1, 'x'));
    for (size_t n = 0; n < good.size(); ++n) reject(good.substr(0, n));
    std::cout << "bundle verification tests passed\n";
}
