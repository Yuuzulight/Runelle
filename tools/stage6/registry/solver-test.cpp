#include "solver.hpp"
#include <iostream>

namespace {
using rn::Deps;
using std::string;
using Rows = std::vector<string>;

void expect(bool value, const char* label) {
    if (!value) throw std::runtime_error(label);
}

template<class Action>
void reject(Action action, const string& reason = {}) {
    try {
        action();
    } catch (const std::runtime_error& e) {
        if (!reason.empty() && reason != e.what()) throw;
        return;
    }
    throw std::runtime_error("expected rejection: " + reason);
}

Rows one(const string&) { return {"1.0.0"}; }
Deps leaf(const string&, const string&) { return {}; }

void parsing() {
    const auto parsed = rn::dependencies(
        "name=root\r\nversion=1.0.0\n# registry_dep ignored *\n"
        "  registry_dep\tfoo-bar  ^2.3.4\r\nregistry_dep a_b ~1.0.0-rc.1\n"
        "registry_dep 4a =1.2.3+build\nregistry_dep last *");
    expect(parsed == Deps{{"foo-bar","^2.3.4"},{"a_b","~1.0.0-rc.1"},
                          {"4a","=1.2.3+build"},{"last","*"}}, "dependency fields");
    expect(rn::dependencies("name=empty\n").empty(), "no dependencies");
    for (const auto& line : Rows{
            "registry_dep", "registry_dep x", "registry_dep=foo 1.0.0", "registry_dep x ^",
            "registry_dep ../path *", "registry_dep x **", "registry_dep x 1.0.0 extra",
            "registry_dep x 1.0.0\nregistry_dep x 1.0.0", "registry_dep x 1.0.0\nregistry_dep x *",
            "registry_dep x 1.0.0-01", "registry_dep x *\rregistry_dep y *",
            string("registry_dep a *\0",17), string(65537,'x')})
        reject([&] { rn::dependencies(line); });
    string manifest;
    for (int i=0; i<63; ++i) manifest += "registry_dep dep"+std::to_string(i)+" *\n";
    expect(rn::dependencies(manifest).size()==63, "edge cap inclusive");
    reject([&] { rn::dependencies(manifest+"registry_dep extra *\n"); });
}

void resolution() {
    auto versions = [](const string&) { return Rows{"1.2.0","1.10.0-rc","1.10.0","1.1.0"}; };
    expect(rn::solve("pkg","^1.0.0",versions,leaf).at("pkg")=="1.10.0", "highest stable");
    expect(rn::solve("pkg","1.10.0-rc",versions,leaf).at("pkg")=="1.10.0-rc", "exact prerelease");

    // A shared transitive dependency forces a lower left version. The stale
    // branch's private package must disappear from the result as well.
    for (bool reverse : {false,true}) {
        std::map<string,int> indexes, archives;
        auto catalog = [&](const string& name) {
            expect(++indexes[name] == 1, "repeated index");
            Rows rows{"1.0.0","2.0.0"};
            if (reverse) std::reverse(rows.begin(), rows.end());
            return rows;
        };
        auto graph = [&](const string& name, const string& version) -> Deps {
            expect(++archives[name+"@"+version] == 1, "repeated manifest");
            if (name=="root") return {{"left","*"},{"right","*"}};
            if (name=="left" && version=="2.0.0") return {{"shared","^2.0.0"},{"discard","*"}};
            if (name=="left" || name=="right") return {{"shared","^1.0.0"}};
            return {};
        };
        const auto result = rn::solve("root","*",catalog,graph);
        expect(result == Deps{{"root","2.0.0"},{"left","1.0.0"},{"right","2.0.0"},
                              {"shared","1.0.0"}}, "diamond");
        expect(archives.count("left@2.0.0"), "highest tried first");
    }
    auto alternatives = [](const string& name) {
        if (name=="blocked") return Rows{};
        return Rows{"1.0.0","2.0.0"};
    };
    for (const string& invalid : Rows{"blocked","root","cycle"}) {
        auto graph = [&](const string& name, const string& version) -> Deps {
            if (name=="root" && version=="2.0.0") return {{invalid,"*"}};
            if (name=="cycle") return {{"root","*"}};
            return {};
        };
        expect(rn::solve("root","*",alternatives,graph)==Deps{{"root","1.0.0"}}, "branch fallback");
        reject([&] { rn::solve("root","^2.0.0",alternatives,graph); });
    }
    reject([&] {
        rn::solve("root","*",alternatives,[](const string& name, const string&) -> Deps {
            if (name=="root") return {{"a","*"},{"b","*"}};
            if (name=="a") return {{"shared","1.0.0"}};
            if (name=="b") return {{"shared","2.0.0"}};
            return {};
        });
    });
}

void portability() {
    // Graph names double as directory names and publisher key stems.
    for (const auto& name : Rows{"con","aUx","PrN","NUL","com1","Lpt9","COM0"}) {
        reject([&] { rn::dependencies("registry_dep "+name+" *"); }, "invalid dependency name");
        reject([&] { rn::solve(name,"*",one,leaf); }, "invalid dependency name");
    }
    expect(rn::dependencies("registry_dep coM11 *").size()==1,"not a device name");
    reject([] { rn::dependencies("registry_dep xyz *\nregistry_dep XyZ *"); });
    reject([] {
        rn::solve("Root","*",one,[](const string& name,const string&) -> Deps {
            if (name=="Root") return {{"child","*"}};
            if (name=="child") return {{"ROOT","*"}};
            return {};
        });
    }, "ambiguous dependency name");
}

void late_pin() {
    // A pin discovered after 20 two-version leaves must not enumerate
    // 2^20 irrelevant combinations before changing A.
    for (bool reverse : {false,true}) {
        Rows trace;
        auto catalog = [&](const string&) {
            return reverse ? Rows{"1.0.0","2.0.0"} : Rows{"2.0.0","1.0.0"};
        };
        auto graph = [&](const string& name,const string& version) -> Deps {
            trace.push_back(name+"@"+version);
            if (name=="root") {
                Deps children{{"A","*"},{"z","*"}};
                for (int k=0;k<20;++k) children.emplace("b"+std::to_string(k),"*");
                return children;
            }
            if (name=="z") return {{"A","1.0.0"}};
            return {};
        };
        const auto result=rn::solve("root","*",catalog,graph);
        expect(result.size()==23 && result.at("A")=="1.0.0" &&
               result.at("z")=="2.0.0" && result.at("root")=="2.0.0", "late pin");
        expect(trace.size()==25 && trace.at(1)=="A@2.0.0" && trace.back()=="A@1.0.0",
               "irrelevant alternatives were fetched");
    }
}

// For each combination of constraints from three two-version parents, compare
// search with all 16 complete assignments. The oracle uses no solver helpers.
void exhaustive_diamonds() {
    const Rows names{"a","b","c"};
    const Rows versions{"1.0.0","2.0.0"};
    const Rows constraints{"*","1.0.0","2.0.0"};
    for (int code=0; code<729; ++code) {
        int digits=code;
        std::map<string,Deps> pins;
        for (const auto& name:names) for (const auto& version:versions) {
            pins[name][version]=constraints[digits%3];
            digits/=3;
        }
        const auto valid=[&](const Deps& assignment) {
            for (const auto& name:names) {
                const auto& pin=pins.at(name).at(assignment.at(name));
                if (pin!="*" && pin!=assignment.at("shared")) return false;
            }
            return true;
        };
        bool possible=false;
        for (int bits=0; bits<16; ++bits)
            if (valid({{"a",versions[bits&1]},{"b",versions[(bits>>1)&1]},
                       {"c",versions[(bits>>2)&1]},{"shared",versions[bits>>3]}})) possible=true;
        auto resolve=[&]() {
            return rn::solve("root","*",[&](const string&){return versions;},
                [&](const string& name,const string& version) -> Deps {
                    if (name=="root") return {{"a","*"},{"b","*"},{"c","*"}};
                    if (name=="shared") return {};
                    return {{"shared",pins.at(name).at(version)}};
                });
        };
        if (possible) expect(valid(resolve()),"invalid diamond assignment");
        else reject(resolve,"no compatible acyclic registry graph");
    }
}

void failures() {
    reject([] { rn::solve("../root","*",one,leaf); });
    reject([] { rn::solve("root","1.0",one,leaf); });
    for (const auto& rows : std::vector<Rows>{{},{"1.0.0","broken"},{"1.0.0","1.0.0"},
            {"1.0.0+a","1.0.0+b"},Rows(513,"1.0.0")})
        reject([&] { rn::solve("root","*",[&](const string&){ return rows; },leaf); });
    auto two = [](const string&) { return Rows{"2.0.0","1.0.0"}; };
    reject([&] {
        rn::solve("root","*",two,[](const string&,const string& version) -> Deps {
            if (version=="2.0.0") throw std::runtime_error("provider rejected archive");
            return {};
        });
    }, "provider rejected archive");
    reject([&] {
        rn::solve("root","*",[](const string& name) -> Rows {
            if (name=="missing") throw std::runtime_error("provider rejected index");
            return {"2.0.0","1.0.0"};
        }, [](const string&,const string& version) -> Deps {
            if (version=="2.0.0") return {{"missing","*"}};
            return {};
        });
    }, "provider rejected index");
    reject([&] {
        rn::solve("root","*",two,[](const string&,const string& version) -> Deps {
            if (version=="2.0.0") return {{"bad","not-semver"}};
            return {};
        });
    }, "invalid dependency range");
}

void limits() {
    // The shorter path visits "a" first. Its remaining height also counts
    // along the longer path through the z nodes.
    int links=30;
    auto chain = [&](const string& name,const string&) -> Deps {
        if (name=="root") return {{"a","*"},{"z1","*"}};
        if (name=="a") return {{"tail","*"}};
        if (name.front()!='z') return {};
        int n = std::stoi(name.substr(1));
        return {{n==links ? "a" : "z"+std::to_string(n+1),"*"}};
    };
    expect(rn::solve("root","*",one,chain).size()==33,"32 edges accepted");
    ++links;
    reject([&] { rn::solve("root","*",one,chain); });

    Deps children;
    for (int i=0;i<63;++i) children.emplace("p"+std::to_string(i),"*");
    auto wide = [&](const string& name, const string& version) -> Deps {
        if (name=="root") return children;
        if (name=="p0" && version=="2.0.0") return {{"extra","*"}};
        return {};
    };
    expect(rn::solve("root","*",one,wide).size()==64,"64 packages accepted");
    reject([&] { rn::solve("root","*",[](const string&){return Rows{"2.0.0"};},wide); });

    // Two versions per node. Every complete chain reaches an empty index.
    // Memoized provider reads stay small while candidate assignments hit the cap.
    reject([] {
        rn::solve("p0","*",[](const string& name){
            return name=="p15" ? Rows{} : Rows{"1.0.0","2.0.0"};
        },[](const string& name,const string&) -> Deps {
            return {{"p"+std::to_string(std::stoi(name.substr(1))+1),"*"}};
        });
    }, "registry search limit");
}
} // namespace

int main() {
    parsing();
    resolution();
    late_pin();
    exhaustive_diamonds();
    portability();
    failures();
    limits();
    std::cout << "registry solver checks passed\n";
}
