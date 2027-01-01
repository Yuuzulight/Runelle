#include "semver.hpp"

#include <iostream>
#include <vector>

static void check(bool ok, const std::string& input) {
    if (!ok) throw std::runtime_error("semver test failed: " + input);
}

int main() {
    using rn::compare_versions;
    using rn::matches;
    using rn::valid_version;

    const std::string longest = "1.2.3+" + std::string(122, 'a');
    for (const std::string& v : std::vector<std::string>{
            "0.0.0", "1.2.3--", "1.2.3-0.b-3.01a+001.fix-7", longest}) {
        check(valid_version(v) && matches(v, v), v);
    }
    for (const std::string& bad : std::vector<std::string>{
            "", "1", "1.2", ".1.2.3", "1..3", "1.2.3.", "1.2.3.4",
            "v1.2.3", " 1.2.3", "1.2.3\n", "01.2.3", "1.02.3", "1.2.03",
            "1.2.3-", "1.2.3-01", "1.2.3-rc.00", "1.2.3-rc..4", "1.2.3-.rc",
            "1.2.3-a.+b", "1.2.3+", "1.2.3+a.", "1.2.3+a..b", "1.2.3+a+b",
            "1.2.3-a_b", "1.2.3-\xc3\xa9", "1.2.3+../a", std::string("1.2.3\0a", 7),
            longest + "a"}) {
        check(!valid_version(bad) && !matches(bad, "*") && !matches("1.2.3", bad), bad);
        bool rejected = false;
        try { (void)compare_versions("1.2.3", bad); }
        catch (const std::invalid_argument&) { rejected = true; }
        check(rejected, bad);
    }

    const std::vector<std::string> ordered = {
        "0.99.99", "1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-alpha.beta",
        "1.0.0-beta", "1.0.0-beta.2", "1.0.0-beta.11", "1.0.0-rc.1", "1.0.0",
        "1.0.1-9007199254740992", "1.0.1-9007199254740993", "1.0.1-A", "1.0.1-a",
        "1.0.1", "1.2.3", "1.10.0", "18446744073709551615.0.0", "18446744073709551616.0.0"
    };
    for (std::size_t i = 0; i < ordered.size(); ++i)
        for (std::size_t j = 0; j < ordered.size(); ++j)
            check(compare_versions(ordered[i], ordered[j]) == (i < j ? -1 : i > j ? 1 : 0),
                  ordered[i] + " vs " + ordered[j]);

    struct example { const char* v; const char* spec; bool expected; };
    for (auto e : std::vector<example>{
            {"1.2.3+first", "=1.2.3+second", true}, {"1.2.3-rc+1", "1.2.3-rc+2", true},
            {"1.2.4", "1.2.3", false}, {"1.2.3", "*", true}, {"1.2.3-rc", "*", false},
            {"1.2.2", "^1.2.3", false}, {"1.99.0", "^1.2.3", true}, {"2.0.0", "^1.2.3", false},
            {"0.2.8", "^0.2.3", true}, {"0.3.0", "^0.2.3", false},
            {"0.0.3", "^0.0.3", true}, {"0.0.4", "^0.0.3", false},
            {"0.0.4", "~0.0.3", true}, {"1.2.9", "~1.2.3", true}, {"1.3.0", "~1.2.3", false},
            {"1.2.3-rc.2", "^1.2.3-rc.1", true}, {"1.2.3-rc.1", "~1.2.3-rc.2", false},
            {"1.2.3", "~1.2.3-rc.2", true}, {"1.2.4-rc", "^1.2.3-rc", false},
            {"1.9.0-beta", "^1.0.0", false}, {"0.0.0", "^0.0.0-beta", true},
            {"18446744073709551616.2.3", "^18446744073709551616.0.0", true},
            {"1.2.3", "^", false}, {"1.2.3", "~*", false}, {"1.2.3", ">=1.0.0", false},
            {"1.2.3", "1.2.*", false}, {"1.2.3", "1.2.3 || *", false}}) {
        check(matches(e.v, e.spec) == e.expected, std::string(e.v) + " vs " + e.spec);
    }
    std::cout << "registry SemVer checks passed\n";
}
