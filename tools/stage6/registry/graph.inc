// Private to client.cpp. All reads and writes use its no-follow, bounded store helpers.
// Each graph is pinned independently by root name and trusted store.
struct pin {
    bool active;
    string fingerprint, snapshot;
    rn::selection selected;
};
using Pins = std::map<string,pin>;
using Keys = std::map<string,rn::publisher>;

const rn::publisher& trusted(Keys& keys,const fs::path& dir,const string& name) {
    check(rn::solver_detail::portable_name(name),"invalid publisher name");
    auto it=keys.find(name);
    if (it!=keys.end()) return it->second;
    const auto key=rn::solver_detail::name_key(name);
    for (const auto& entry:keys)
        check(rn::solver_detail::name_key(entry.first)!=key,"publisher name alias");
    check(keys.size()<64,"graph publisher limit");
    return keys.try_emplace(name,read_file(dir/(name+".pem"),4096)).first->second;
}

string encode_graph(const string& prefix,const string& range,const Pins& pins) {
    string out=prefix+range+"\n";
    for (const auto& [name,p]: pins)
        out+=(p.active ? "active " : "floor ")+name+" "+p.fingerprint+" "+
             p.selected.version+" "+p.selected.digest+" "+std::to_string(p.snapshot.size())+
             "\n"+p.snapshot;
    return out;
}

Pins read_graph(const string& text,const string& prefix,const string& range,bool locked,
                const fs::path& dir,Keys& keys) {
    auto pos=text.find('\n');
    check(pos!=string::npos && text.rfind(prefix,0)==0 && pos>prefix.size(),"graph origin or root");
    const auto old_range=text.substr(prefix.size(),pos-prefix.size());
    check(!locked || old_range==range,"graph constraint changed");
    Pins pins;
    ++pos;
    while (pos<text.size()) {
        const auto end=text.find('\n',pos);
        check(end!=string::npos && end-pos<512 && pins.size()<64,"graph record");
        auto h=rn::fields(text.substr(pos,end-pos),6);
        auto length=rn::decimal(h[5]);
        pos=end+1;
        check((h[0]=="active" || h[0]=="floor") && length<=index_limit &&
              length<=text.size()-pos && (pins.empty() || pins.rbegin()->first<h[1]),"graph framing");
        const auto& pub=trusted(keys,dir,h[1]);
        check(pub.fingerprint==h[2],"graph publisher changed");
        auto snapshot=text.substr(pos,length);
        pos+=length;
        auto choice=rn::resolve(snapshot,pub,h[1],h[3]);
        check(choice.version==h[3] && choice.digest==h[4],"graph pin mismatch");
        pins.emplace(h[1],pin{h[0]=="active",h[2],std::move(snapshot),std::move(choice)});
    }
    check(encode_graph(prefix,old_range,pins)==text,"noncanonical graph lock");
    return pins;
}

void fresh(const rn::selection& row) {
    auto now=std::time(nullptr);
    check(rn_snapshot_fresh(row.expires,now),"expired dependency");
}

rn::Deps edges(const Files& files) {
    for (const auto& [path,bytes]:files)
        if (path=="runelle.pkg") return rn::dependencies(bytes);
    throw std::runtime_error("missing dependency manifest");
}

#ifdef _WIN32
// Move one flushed selector on the same NTFS volume. Its envelope selects
// exactly one immutable directory, including on repair of the same pins.
// Interrupted writes may leave unselected directories. Never guess a floor
// from them, or delete them recursively on a failed update.
fs::path publish_generation(const fs::path& base,const string& state,const Pins& pins,
                            const Keys& keys,const std::map<string,string>& archives) {
    const auto id=generation_id();
    const auto envelope="runelle-ntfs/v1 "+id+"\n"+state;
    const auto generation=base/rn::sha256(envelope);
    create_dir(generation);
    for(const auto& [name,p]:pins) {
        if(!p.active) continue;
        auto object=generation/name;
        create_dir(object);
        const auto& bytes=archives.at(p.selected.digest);
        const auto files=rn::authenticate(p.selected,keys.at(name),name,bytes);
        save(object/"archive",bytes);
        check(read_file(object/"archive",bytes.size())==bytes,"staged archive changed");
        create_dir(object/"src");
        for(const auto& [path,data]:files) {
            auto file=object/"src"/path;
            auto folder=object/"src";
            for(const auto& component:fs::path(path).parent_path()) {
                folder/=component;
                if(!CreateDirectoryW(folder.c_str(),attributes(true)))
                    check(GetLastError()==ERROR_ALREADY_EXISTS,"cannot create source folder");
                private_dir(folder);
            }
            save(file,data);
        }
        check(contents_match(object,files),"staged source changed");
    }
    const auto staged=base/("next-"+id);
    save(staged,envelope);
    check(read_file(staged,envelope.size())==envelope,"staged lock changed");
    for(const auto& entry:pins) if(entry.second.active) fresh(entry.second.selected);
    check(MoveFileExW(staged.c_str(),(base/"registry.lock").c_str(),
                      MOVEFILE_REPLACE_EXISTING|MOVEFILE_WRITE_THROUGH),"selector exchange failed");
    return generation;
}
#else
// Only called after reconstructing exactly the locked graph from authenticated
// cached archives. Keep the old tree, including any links, entirely untouched.
void repair_generation(const fs::path& generation,const Pins& pins,const Keys& keys,
                       const std::map<string,string>& archives) {
#if (defined(__linux__) && defined(RENAME_EXCHANGE)) || (defined(__APPLE__) && defined(RENAME_SWAP))
    const auto base=generation.parent_path();
    auto pattern=(base/".quarantine-XXXXXX").string();
    check(mkdtemp(pattern.data())!=nullptr,"cannot stage graph repair");
    const fs::path replacement(pattern);
    try {
        for (const auto& [name,p]:pins) {
            if (!p.active) continue;
            const auto& bytes=archives.at(p.selected.digest);
            const auto files=rn::authenticate(p.selected,keys.at(name),name,bytes);
            store_object(replacement,replacement/name,files,bytes);
            verify_tree(replacement/name,files);
        }
        sync_dir(replacement);
        for (const auto& entry:pins) if (entry.second.active) fresh(entry.second.selected);
        // No two-rename fallback: never expose a missing or mixed generation.
#ifdef __APPLE__
        check(renamex_np(replacement.c_str(),generation.c_str(),RENAME_SWAP)==0,
              "atomic graph repair unavailable");
#else
        check(renameat2(AT_FDCWD,replacement.c_str(),AT_FDCWD,generation.c_str(),
                        RENAME_EXCHANGE)==0,"atomic graph repair unavailable");
#endif
    } catch (...) {
        // Before the exchange, only our own newly created files live here.
        std::error_code ignored;
        fs::remove_all(replacement,ignored);
        throw;
    }
    // On sync failure retain both trees. Never clean up the displaced generation.
    sync_dir(base);
#else
    (void)generation; (void)pins; (void)keys; (void)archives;
    throw std::runtime_error("atomic graph repair unavailable");
#endif
}

#endif

void graph(const string& name,const string& range,const fs::path& root,const fs::path& dir,
           const string& origin,bool test,bool locked) {
    check(rn::solver_detail::portable_name(name),"invalid graph root");
    const char* option=std::getenv("RUNELLE_REPAIR_GRAPH");
    check(!option || (locked && string(option)=="1"),"graph repair requires graph-locked and value 1");
    bool damaged=false;
    const auto base=root/(".graph-"+name);
#ifdef _WIN32
    check_root(root);
    check_root(dir);
    win_handle guard(CreateFileW((root/".registry-guard").c_str(),GENERIC_READ|GENERIC_WRITE,
                     0,attributes(false),locked?OPEN_EXISTING:OPEN_ALWAYS,FILE_FLAG_OPEN_REPARSE_POINT,nullptr));
    inspect(guard.h,false);
    if (!locked && !CreateDirectoryW(base.c_str(),attributes(true)))
        check(GetLastError()==ERROR_ALREADY_EXISTS,"cannot create graph");
    private_dir(base);
    string envelope;
#else
    private_dir(root);
    private_dir(dir);
    if (!locked && mkdir(base.c_str(),0700)==0) sync_dir(root);
    private_dir(base);
    fd guard(open(base.c_str(),O_RDONLY|O_DIRECTORY|O_CLOEXEC|O_NOFOLLOW));
    check(flock(guard.value,LOCK_EX|LOCK_NB)==0,"graph busy");
#endif
    const auto lock=base/"registry.lock";
    const string prefix="runelle-graph/v1 "+origin+" "+name+" ";
    Keys keys;
    Pins prior;
    string previous;
    if (fs::symlink_status(lock).type()!=fs::file_type::not_found) {
#ifdef _WIN32
        envelope=read_file(lock,64*(index_limit+512)+2048);
        const string marker="runelle-ntfs/v1 ";
        check(envelope.rfind(marker,0)==0 && envelope.find('\n')==marker.size()+32,"graph selector");
        rn::unhex(envelope.substr(marker.size(),32),16);
        previous=envelope.substr(marker.size()+33);
#else
        previous=read_file(lock,64*(index_limit+512)+1024);
#endif
        prior=read_graph(previous,prefix,range,locked,dir,keys);
        check(prior.count(name) && prior.at(name).active,"missing root");
    } else check(!locked && fs::is_empty(base),"missing graph lock");

#ifdef _WIN32
    const auto old_generation=base/rn::sha256(envelope);
    if (!previous.empty()) private_dir(old_generation);
#else
    const auto old_generation=base/rn::sha256(previous);
#endif
    if (locked) private_dir(old_generation);
    std::map<string,string> snapshots,archives;
    std::map<string,std::map<string,rn::selection>> eligible;
    auto versions=[&](const string& package) {
        std::vector<string> result;
        auto old=prior.find(package);
        if (locked) {
            check(old!=prior.end() && old->second.active,"unlocked dependency");
            auto& row=old->second.selected;
            fresh(row);
            eligible[package][row.version]=row;
            result.push_back(row.version);
            return result;
        }
        const auto& pub=trusted(keys,dir,package);
        auto& data=snapshots[package];
        data=rn::get(origin+"/v1/packages/"+package+"/signed-index",index_limit,test);
        auto rows=rn::catalog(data,pub,package);
        fresh(rows.front());
        if (old!=prior.end())
            check(rn_snapshot_allowed(old->second.selected.serial,rows.front().serial,
                                      old->second.snapshot==data),"dependency snapshot rollback");
        for (const auto& row:rows) {
            if (old!=prior.end()) {
                auto& floor=old->second.selected;
                int order=rn::compare_versions(row.version,floor.version);
                if (order<0) continue;
                check(rn_version_allowed(order,row.version==floor.version && row.digest==floor.digest),
                      "dependency replacement");
            }
            result.push_back(row.version);
            eligible[package][row.version]=row;
        }
        return result;
    };

    size_t remaining=64*1024*1024;
    auto manifest=[&](const string& package,const string& version) {
        const auto& row=eligible.at(package).at(version);
        check(row.size<=remaining && archives.size()<128,"graph download limit");
        remaining-=row.size;
        const auto object=old_generation/package;
        if (locked) private_dir(object);
        auto& bytes=archives[row.digest];
        bytes=locked ? read_file(object/"archive",row.size) :
            rn::get(origin+"/v1/packages/"+package+"/"+version+"/archive",row.size,test);
        auto files=rn::authenticate(row,keys.at(package),package,bytes);
        if (locked) {
#ifdef _WIN32
            if (!contents_match(object,files)) {
                check(option!=nullptr,"installed file differs");
                damaged=true;
            }
#else
            try { verify_tree(object,files); }
            catch (const std::runtime_error&) {
                if (!option) throw;
                damaged=true;
            }
#endif
        }
        return edges(files);
    };
    const auto solution=rn::solve(name,range,versions,manifest);
    Pins next=prior;
    // Retain removed packages as inactive rollback floors, including on reintroduction.
    for (auto& entry:next) entry.second.active=false;
    for (const auto& [package,version]:solution) {
        const auto& row=eligible.at(package).at(version);
        fresh(row);
        if (!locked) next[package]={true,keys.at(package).fingerprint,snapshots.at(package),row};
        else next.at(package).active=true;
    }
    const string state=encode_graph(prefix,range,next);
#ifdef _WIN32
    auto generation=old_generation;
    if (locked) {
        check(state==previous,"unreachable locked package");
        for(auto& p:fs::directory_iterator(generation))
            check(solution.count(p.path().filename().string()),"unexpected graph directory");
    }
    if(!locked || damaged) generation=publish_generation(base,state,next,keys,archives);
#else
    const auto generation=base/rn::sha256(state);
    if (locked) check(state==previous,"unreachable locked package");
    if (locked || fs::symlink_status(generation).type()!=fs::file_type::not_found) {
        private_dir(generation);
        for (auto& p:fs::directory_iterator(generation))
            check(solution.count(p.path().filename().string()),"unexpected graph directory");
    }
    if (damaged) repair_generation(generation,next,keys,archives);
    if (!locked) {
        staging scratch(base);
        const bool reuse=fs::symlink_status(generation).type()!=fs::file_type::not_found;
        const auto destination=reuse ? generation : scratch.path/"generation";
        if (!reuse) check(mkdir(destination.c_str(),0700)==0,"cannot stage graph");
        for (const auto& [package,version]:solution) {
            const auto& row=eligible.at(package).at(version);
            const auto& bytes=archives.at(row.digest);
            auto files=rn::authenticate(row,keys.at(package),package,bytes);
            if (reuse) private_dir(destination/package);
            store_object(destination,destination/package,files,bytes);
        }
        if (!reuse) {
            fs::rename(destination,generation);
            sync_dir(base);
        }
        for (const auto& [package,version]:solution) fresh(next.at(package).selected);
        publish(base,state);
    }
#endif
    std::cout << generation.string() << '\n';
}
