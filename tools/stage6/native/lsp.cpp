// Native Stage-6 LSP. Requests only see open buffers and explicit startup snapshots.
#include "json.hpp"
#include "lsp-catalog.hpp"
#include <algorithm>
#include <cctype>
#include <cstdio>
#include <iostream>
#include <filesystem>
#include <fstream>
#include <set>
#include <sstream>
#ifdef _WIN32
#include <io.h>
#include <fcntl.h>
#endif

namespace {
using namespace std;
constexpr size_t messageLimit = 1048576;
const J legend = J::parse(R"({
    "tokenTypes":["keyword","function","type","struct","parameter","variable","number",
                  "string","comment","operator","macro","property","enum","enumMember","namespace"],
    "tokenModifiers":["declaration","definition","readonly","defaultLibrary"]
})");
struct Position {
    int line=0, col=0;
    J json() const { return J{{"line",line},{"character",col}}; }
};
J rangeOf(Position a,Position b) {
    return J{{"start",a.json()},{"end",b.json()}};
}
bool one(const string &w, initializer_list<string_view> choices) {
    return find(choices.begin(),choices.end(),w)!=choices.end();
}
bool alpha(char c) { return isalpha((unsigned char)c)||c=='_'; }
bool digit(char c) { return c>='0'&&c<='9'; }
bool ident(char c) { return alpha(c)||digit(c); }

struct Token {
    string word;
    int kind=9; // semantic legend index for literals, 5 for unclassified names
    Position pos, end;
    int peer=-1, parent=-1;
    J range() const {return rangeOf(pos,end);}
};
struct Symbol {
    int token, start, stop, kind;
    string type, owner, detail;
};
struct Document {
    int version;
    string source;
    Position end;
    vector<Token> tokens;
    vector<int> code;
    vector<Symbol> symbols;
    map<string,vector<int>> byName;
    map<int,string> receivers;
    map<int,int> declaration;
    map<string,set<string>> variants, operations;
    map<int,int> bodies; // function name token -> opening brace
    vector<pair<int,J>> fixes;
    map<int,string> effectSummary;
    J diagnostics=J::array();
    int n=0;
    bool valid=true;

    const Token &at(int i) const {
        static const Token empty{};
        return (i<0||i>=n)?empty:tokens[code[i]];
    }
    const string &w(int i) const { return at(i).word; }
    int after(int i) const { return at(i).peer>i?at(i).peer+1:i+1; }
    void diag(const Token &t,string codeName,string message) {
        if (codeName=="Syntax"||codeName=="StringEnd") valid=false;
        if (diagnostics.arr.size()<100)
            diagnostics.arr.push_back(J{{"code",codeName},{"source","runelle"},{"severity",1},
                                        {"range",t.range()},{"message",message.substr(0,256)}});
    }
    void lex() {
        vector<int> stack;
        size_t i=0;
        bool block=false;
        auto peek=[&]() {return i<source.size()?source[i]:'\0';};
        auto advance=[&]() {end.col+=runelle_json::scalar(source,i)>65535?2:1;};
        while (i<source.size()) {
            char c=peek();
            if (c=='\r'||c=='\n') {
                ++i;
                if (c=='\r'&&peek()=='\n') ++i;
                ++end.line; end.col=0;
                continue;
            }
            if (!block&&(c==' '||c=='\t')) {advance();continue;}
            if (tokens.size()>=32768) throw length_error("DocumentLimit");
            size_t start=i;
            Position pos=end;
            bool bad=false;
            int kind=9;
            if (block||source.compare(i,2,"/*")==0) {
                if (!block) {advance();advance();block=true;}
                while (i<source.size()&&peek()!='\n'&&peek()!='\r') {
                    if (source.compare(i,2,"*/")==0) {advance();advance();block=false;break;}
                    advance();
                }
                kind=8;
            } else if (source.compare(i,2,"//")==0) {
                while (i<source.size()&&peek()!='\n'&&peek()!='\r') advance();
                kind=8;
            } else if (c=='"'||c==39) {
                advance();
                while (i<source.size()&&peek()!='\n'&&peek()!='\r'&&peek()!=c) {
                    if (peek()=='\\') {
                        advance();
                        if(i==source.size()||peek()=='\r'||peek()=='\n') break;
                    }
                    advance();
                }
                if (peek()==c) advance(); else bad=true;
                kind=7;
            } else if (alpha(c)) {
                while (ident(peek())) advance();
                kind=5;
                if(i-start>256) throw length_error("IdentifierLimit");
            } else if (digit(c)) {
                while(digit(peek())) advance();
                if(peek()=='.'&&i+1<source.size()&&digit(source[i+1])) {
                    advance();
                    while(digit(peek())) advance();
                }
                if(peek()=='e'||peek()=='E') {
                    advance();
                    if((peek()=='+'||peek()=='-')&&i+1<source.size()&&digit(source[i+1])) advance();
                }
                while(ident(peek())) advance();
                kind=6;
            } else if(source.compare(i,3,"..=")==0) {
                advance(); advance(); advance();
            } else if (one(source.substr(i,2),{"::","->","=>","==","!=","<=",">=","&&","||","<<",">>","..","+=","-=","*=","/="})) {
                advance(); advance();
            } else advance();
            tokens.push_back({source.substr(start,i-start),kind,pos,end,-1,stack.empty()?-1:stack.back()});
            auto &tok=tokens.back();
            if (bad) {
                if(c==39)diag(tok,"Syntax","Unterminated character literal");
                else diag(tok,"StringEnd","Unterminated string literal");
            }
            if (kind==8) continue;
            code.push_back(int(tokens.size()-1));
            int j=n++;
            if (one(tok.word,{"{","(","["})) {
                stack.push_back(j);
                if(stack.size()>256) throw length_error("NestingLimit");
            }
            if (one(tok.word,{"}",")","]"})) {
                if (stack.empty()||w(stack.back())[0]+(c==')'?1:2)!=c) diag(tok,"Syntax","Unexpected closing delimiter");
                else {
                    tok.peer=stack.back();
                    tokens[code[tok.peer]].peer=j;
                    stack.pop_back();
                }
            }
        }
        for(int j:stack) diag(at(j),"Syntax","Unclosed "+w(j));
        if(block) diag(tokens.back(),"Syntax","Unterminated block comment");
    }
    int findWord(int i,string_view target,int stop) const {
        for(;i<min(stop,n);++i) if(w(i)==target) return i;
        return -1;
    }
    void add(int i,int kind,string type="",string owner="",int start=0,int stop=-1,string detail="") {
        if(at(i).kind!=5||declaration.count(i)) return;
        if(symbols.size()>=4096||byName[w(i)].size()>=256) throw length_error("SymbolLimit");
        declaration[i]=int(symbols.size());
        byName[w(i)].push_back(int(symbols.size()));
        symbols.push_back({i,start,stop<0?n:stop,kind,type,owner,detail});
    }
    const Symbol *lookup(const string &word,int i,const string &owner="") const {
        auto entry=byName.find(word);
        if(entry==byName.end()) return nullptr;
        const Symbol *best=nullptr;
        for(int j:entry->second) {
            const auto &s=symbols[j];
            if(s.owner!=owner||s.start>i||s.stop<i) continue;
            if(!best||s.start>best->start) best=&s;
        }
        return best;
    }
    string ownerAt(int i) const {
        if(w(i-1)=="::") return w(i-2);
        if(w(i-1)==".") {
            auto recv=lookup(w(i-2),i);
            return recv?recv->type:"?";
        }
        int parent=at(i).parent;
        if(w(i+1)!=":")return "";
        auto it=receivers.find(parent);
        if(it!=receivers.end())return it->second;
        if(w(parent)=="{"&&at(parent-1).kind==5&&(i==parent+1||w(i-1)==",")) {
            auto type=lookup(w(parent-1),0);
            if(type&&type->kind==3)return w(parent-1);
            auto ext=imported.find({"",w(parent-1)});
            if(ext!=imported.end()&&ext->second.symbol&&ext->second.symbol->kind==3)return w(parent-1);
        }
        return "";
    }
    const Symbol *resolve(int i) const {
        if (i<0||i>=n||at(i).kind!=5) return nullptr;
        auto it=declaration.find(i);
        if(it!=declaration.end()) return &symbols[it->second];
        return lookup(w(i),i,ownerAt(i));
    }
    // Keep nested bindings inside their arm or closure. An identically
    // spelled parameter in the enclosing function remains visible afterwards.
    void indexBindings(int i) {
        if(w(i)=="|"&&one(w(i-1),{"=","return","(","[","{",",",":",";","->","=>"})) {
            int close=findWord(i+1,"|",i+128);
            if(close<0||!one(w(close+1),{"->","{"}))return;
            int body=findWord(close+1,"{",close+40);
            if(body<0||at(body).peer<0)return;
            for(int j=i+1;j<close;j=after(j)) {
                if((j==i+1||w(j-1)==",")&&at(j).kind==5)
                    add(j,4,w(j+1)==":"?w(j+2):"","",i,at(body).peer,"closure");
            }
        }
        if(w(i)!="=>"||w(i-1)!=")")return;
        int open=at(i-1).peer, block=at(i).parent;
        if(open<1||block<0||w(block)!="{"||at(block).peer<0)return;
        int end=i+1;
        while(end<at(block).peer&&w(end)!=",")end=after(end);
        for(int j=open+1;j<i-1;j=after(j)) {
            if((j==open+1||w(j-1)==",")&&at(j).kind==5&&w(j)!="_")
                add(j,5,"","",open,end,"match binding");
        }
    }
    void index() {
        if(at(0).kind==5&&!one(w(0),{"program","spell","system","module","domain","import","access",
            "export","pub","grant","manifest","extern","fn","art","struct","form","enum","element",
            "aspect","service","foundation","trait","impl","const","rune","kernel","incantation",
            "collection","weave","return"}))
            diag(at(0),"Syntax","Unexpected top-level token "+w(0));
        // Map nominal owners before indexing nested method declarations.
        for(int i=0;i<n;i++) {
            auto &k=w(i);
            if(k=="grant"&&w(i+2)!="for")continue; // grant art is an export
            if (one(k,{"struct","form","enum","element","trait","service","foundation","impl","grant","provide","channel"})&&at(i+1).kind==5) {
                int body=findWord(i+2,"{",i+50);
                if(body<0) continue;
                string name=w(w(i+2)=="for"?i+3:i+1);
                receivers[body]=name;
                if(one(k,{"grant","impl","provide","channel"})) continue;
                int kind=one(k,{"enum","element"})?12:one(k,{"struct","form"})?3:2;
                add(i+1,kind,k);
                if(kind==2) continue;
                for(int j=body+1;j<at(body).peer;j=after(j)) {
                    if(at(j).kind!=5||!(j==body+1||w(j-1)==",")) continue;
                    add(j,kind==12?13:11,w(j+1)==":"?w(j+2):name,name);
                    if(kind==12) variants[name].insert(w(j));
                }
            }
        }
        for(int i=0;i<n;i++) {
            auto &k=w(i);
            int stop=at(at(i).parent).peer;
            indexBindings(i);
            if(one(k,{"fn","art"})&&at(i+1).kind==5) {
                int args=i+2;
                if(w(args)=="<") {
                    int depth=0;
                    do {
                        if(w(args)=="<") ++depth;
                        if(w(args)==">") --depth;
                        if(w(args)==">>") depth-=2;
                        ++args;
                    } while(depth>0&&args<n&&args<i+128);
                }
                if(w(args)!="(") {
                    diag(at(i+1),"Syntax","Expected parameter list after "+w(i+1));
                    continue;
                }
                if(at(args).peer<0) continue;
                int close=at(args).peer;
                auto r=receivers.find(at(i).parent);
                string owner=r==receivers.end()?"":r->second;
                if(!owner.empty()) operations[owner].insert(w(i+1));
                add(i+1,1,w(close+1)=="->"?w(close+2):"",owner);
                if(w(i-1)=="extern"||(!owner.empty()&&w(close+3)=="}")) continue;
                int body=findWord(close+1,"{",close+40);
                if(body<0||at(body).parent!=at(i).parent) continue;
                if (at(body).peer>body) bodies[i+1]=body;
                for(int j=args+1;j<close;j=after(j)) {
                    if(at(j).kind==5&&(w(j+1)==":"||w(j)=="self"))
                        add(j,4,w(j)=="self"?owner:w(j+2),"",args,at(body).peer);
                }
            }
            if(one(k,{"let","bind","const","rune"})) {
                int j=i+1+(w(i+1)=="mut");
                add(j,5,w(j+1)==":"?w(j+2):"","",at(i).parent<0?0:j,stop);
            }
            if(one(k,{"tether","anchor"})&&at(i).parent>=0&&!one(w(i+1),{":","("})&&
               (at(i-1).end.line!=at(i).pos.line||!one(w(i-1),{".","::"}))) {
                int body=findWord(i+1,"{",i+80);
                int as=findWord(i+1,"as",body);
                if(as<0||w(as+2)!=","||at(as+1).kind!=5||at(as+3).kind!=5)
                    diag(at(i),"Syntax","Expected as pointer, length before tether block");
                else {
                    add(as+1,5,"u64","",as,at(body).peer,"tether ptr");
                    add(as+3,5,"u64","",as,at(body).peer,"tether len");
                }
            }
        }
    }
    // Mirrors the Stage-6 RMI export categories, without reading .rmi files.
    // A local declaration takes precedence. Only direct imports are visible.
    struct Target {
        const Document *doc=nullptr;
        const Symbol *symbol=nullptr;
    };
    using Name=pair<string,string>; // owner and spelling
    map<Name,Target> imported;
    map<int,Target> importTokens;
    map<int,int> imports; // module token -> selected name token, or -1 for all
    map<string,const Document *> modules;
    set<int> exported;
    string module, uri;
    size_t localIssues=0;

    void indexExports() {
        if(one(w(0),{"module","domain"}) && at(1).kind==5) {
            module=w(1);
            add(1,14,w(0));
        }
        for(int i=0;i<n;++i) {
            if(at(i).parent!=-1||!one(w(i),{"import","access"})) continue;
            if(at(i+1).kind!=5) {diag(at(i),"Syntax","Expected a module name");continue;}
            // Also recognize the hosted editor's explicit mod.symbol selector.
            imports[i+1]=w(i+2)=="."?i+3:-1;
            if(imports.size()>64) throw length_error("ImportLimit");
        }
        for(auto &s:symbols) {
            if(at(s.token).parent!=-1||!one(w(s.token-2),{"export","pub","grant","manifest"})) continue;
            if(w(s.token+1)=="<") continue; // template, not a concrete RMI entry
            if(one(w(s.token-1),{"fn","art","struct","form","enum","element","service","foundation"}))
                exported.insert(s.token);
        }
        for(auto &s:symbols) {
            if(s.owner.empty())continue;
            int body=at(s.token).parent;
            if(body<1)continue;
            // An impl on an exported type does not export its methods.
            auto owner=lookup(s.owner,0);
            if(owner&&exported.count(owner->token)&&owner->token==body-1) exported.insert(s.token);
        }
    }
    Target target(int i) const {
        if(at(i).kind!=5) return {};
        if(auto it=importTokens.find(i);it!=importTokens.end())return it->second;
        if(auto s=resolve(i))return {this,s};
        auto owner=ownerAt(i);
        if(!owner.empty()&&lookup(owner,0)) return {};
        auto it=imported.find({owner,w(i)});
        return it==imported.end()?Target{}:it->second;
    }
    void link(const map<string,const Document *> &available) {
        imported.clear();
        importTokens.clear();
        modules=available;
        diagnostics.arr.resize(localIssues);
        fixes.clear();
        effectSummary.clear();
        set<string> hidden;
        bool incomplete=false;
        for(auto [m,selected]:imports) {
            importTokens[m]={};
            if(selected>=0)importTokens[selected]={};
            auto found=available.find(w(m));
            if(found==available.end()||!found->second||!found->second->valid) {
                bool ambiguous=found!=available.end()&&!found->second;
                diag(at(m),ambiguous?"AmbiguousModule":"MissingModule",
                    (ambiguous?"Multiple open modules named ":"No valid open module named ")+w(m));
                incomplete=true;
                continue;
            }
            const auto *lib=found->second;
            if(lib==this) {
                diag(at(m),"ImportCycle","A module cannot import itself");
                incomplete=true;
                continue;
            }
            importTokens[m]={lib,&lib->symbols[lib->declaration.at(1)]};
            for(auto &s:lib->symbols) {
                if(s.start!=0||s.kind==14)continue;
                auto &name=lib->w(s.token);
                if(selected>=0&&w(selected)!=(s.owner.empty()?name:s.owner))continue;
                if(!lib->exported.count(s.token)) {
                    if(s.owner.empty())hidden.insert(name);
                    continue;
                }
                Target ref{lib,&s};
                auto [it,first]=imported.emplace(Name{s.owner,name},ref);
                if(!first&&it->second.symbol!=&s)it->second={};
                if(selected>=0&&s.owner.empty())importTokens[selected]=it->second;
                if(imported.size()>4096) {
                    imported.clear();
                    importTokens.clear();
                    diag(at(m),"Limit","Import symbol limit exceeded");
                    return;
                }
            }
            if(selected>=0&&!importTokens[selected].symbol) {
                bool missing=!lib->lookup(w(selected),0);
                diag(at(selected),missing?"MissingExport":"PrivateExport","No unique export named "+w(selected));
            }
        }
        // Members of ambiguous types cannot be resolved independently.
        for(auto &[name,ref]:imported) if(!name.first.empty()) {
            auto owner=imported.find({"",name.first});
            if(owner==imported.end()||owner->second.doc!=ref.doc)ref={};
        }
        for(int i=0;i<n;i++) {
            if(at(i).kind!=5||importTokens.count(i)||resolve(i)) continue;
            auto it=imported.find({ownerAt(i),w(i)});
            if(it!=imported.end()&&!it->second.symbol) {
                diag(at(i),"AmbiguousImport","Multiple declarations of "+w(i));
            } else if(it==imported.end()&&w(i+1)=="("&&ownerAt(i).empty()&&!docs.obj.count(w(i))) {
                if(hidden.count(w(i)))diag(at(i),"PrivateExport",w(i)+" is private");
                else if(!incomplete&&!imports.empty()&&w(i).find("r6_")!=0&&!one(w(i),{"read","write","get","put"}))
                    diag(at(i),"MissingExport","No declaration or open export named "+w(i));
            }
        }
    }
    void check() {
        for(int i=0;i<n;i++) {
            if(one(w(i),{"provide","channel"})&&w(i+2)=="{") {
                const auto *unit=target(i+1).doc;
                if(!unit||!unit->operations.count(w(i+1))) continue;
                for(int j=i+3;j<at(i+2).peer;j=after(j)) {
                    if(w(j+1)==":"&&!unit->operations.at(w(i+1)).count(w(j)))
                        diag(at(j),"UnknownServiceOp","Unknown service operation "+w(j));
                }
            }
            if(w(i)=="match"&&w(i+2)=="{") {
                auto s=resolve(i+1);
                if(!s||at(i+2).peer<0) continue;
                const Document *unit=this;
                if(!lookup(s->type,0)) {
                    auto importedType=imported.find({"",s->type});
                    if(importedType!=imported.end())unit=importedType->second.doc;
                }
                if(!unit||!unit->variants.count(s->type))continue;
                auto missing=unit->variants.at(s->type);
                for(int j=i+3;j<at(i+2).peer;j=after(j)) {
                    if(j!=i+3&&w(j-1)!=",") continue;
                    if(w(j)=="_") {missing.clear();break;}
                    missing.erase(w(w(j+1)=="::"?j+2:j));
                }
                if(!missing.empty()) diag(at(i),"NonExhaustiveMatch","Missing variant "+*missing.begin());
            }
        }
    }

    // The index is rebuilt after every buffer replacement. References
    // never outlive that snapshot; queues follow deterministic URI order.
    using Site=pair<const Document *,int>;
    struct Effects {
        map<string,Site> origin;
        vector<Site> callers;
    };
    using Graph=map<Site,Effects>;
    using Work=vector<pair<Site,string>>;
    static void record(Graph &graph, Work &queue, Site caller, const string &name, Site leaf) {
        if(graph[caller].origin.emplace(name,leaf).second) queue.emplace_back(caller,name);
    }
    void collectEffects(Graph &graph, Work &queue) const {
        for(auto [fn,body]:bodies) {
            for(int i=body+1;i<at(body).peer;++i) {
                auto note=[&](const string &name) {record(graph,queue,{this,fn},name,{this,i});};
                const auto &word=w(i);
                if(one(word,{"/","%"})) note("!div0");
                if(one(word,{"+","-","*"})) note("!overflow");
                if(at(i).kind!=5||!one(w(i+1),{"(","<"}))continue;
                const auto &entry=docs[word].arr;
                if(word.find("r6_")==0&&entry.size()>=4) {
                    for(auto &cap:entry[2].arr) note(cap.str);
                    for(auto &fault:entry[3].arr) note("!"+fault.str);
                } else if(word=="write_byte") {
                    note("io");
                    note("!io");
                } else if(one(word,{"geis","ward"})) note("!geis");
                else if(word.find("ptr_")==0) note("!bounds");
                else {
                    auto callee=target(i);
                    if(callee.symbol&&callee.doc->bodies.count(callee.symbol->token))
                        graph[{callee.doc,callee.symbol->token}].callers.emplace_back(this,fn);
                }
            }
        }
    }
    void checkEffects(const Graph &graph) {
        for(auto [fn,body]:bodies) {
            auto it=graph.find({this,fn});
            if(it==graph.end())continue;
            const auto &info=it->second;
            for(const auto &entry:info.origin) {
                auto &name=entry.first;
                effectSummary[fn]+=(name[0]=='!'?"\n- Fault: ":"\n- Capability: ")+name.substr(name[0]=='!');
            }
            // Collect contiguous annotation lines before the declaration.
            int start=fn-1;
            if(one(w(start-1),{"pub","manifest","export","grant","kernel","incantation"})) --start;
            int line=at(start).pos.line;
            int annotation[2]={-1,-1};
            bool pure=false;
            set<string> declared[2];
            for(int j=code[start]-1;j>=0;--j) {
                const auto &t=tokens[j];
                if(t.kind!=8 || t.pos.line!=--line || t.word.size()>1024) break;
                string text=t.word;
                replace(text.begin(),text.end(),',',' ');
                istringstream input(text);
                string mode,value;
                input>>mode;
                bool fault=one(mode,{"//@faults","//@fails"});
                if(!fault&&!one(mode,{"//@pure","//@still","//@invokes","//@needs"})) break;
                annotation[fault]=j;
                pure |= one(mode,{"//@pure","//@still"});
                while(input>>value) if(value!="none") declared[fault].insert(value);
            }
            for(int fault=0;fault<=1;fault++) {
                if(annotation[fault]<0) continue;
                set<string> allowed=declared[fault];
                if(!fault&&pure) allowed.clear();
                bool missing=false;
                for(auto &[name,site]:info.origin) {
                    const auto &[leaf,origin]=site;
                    if((name[0]=='!')!=fault) continue;
                    auto key=name.substr(fault);
                    if(!allowed.insert(key).second)continue;
                    missing=true;
                    if(diagnostics.arr.size()>=100) return;
                    auto reason=fault?"UndeclaredFault":pure?"PureViolation":"UndeclaredCapability";
                    diag(at(fn),reason,"Function '"+w(fn)+"' requires "+
                         (fault?"fault":"capability")+" '"+key+"' via '"+leaf->w(origin)+"'");
                    auto &issue=diagnostics.arr.back();
                    issue["source"]="runelle-effect";
                    issue["data"]=J{{"functionName",w(fn)},{"leafLine",leaf->at(origin).pos.line},
                        {"declLine",at(start).pos.line},{"callChainText",leaf->w(origin)},
                        {fault?"missingFault":"missingCapability",key}};
                    issue["relatedInformation"]=J::array({J{{"location",leaf->location(leaf->uri,origin)},
                        {"message","Triggered by "+leaf->w(origin)}}});
                }
                if(!missing) continue;
                string replacement=fault?"//@fails":"//@needs";
                const auto &old=tokens[annotation[fault]];
                if(old.word.find("//@invokes")==0) replacement="//@invokes";
                if(old.word.find("//@faults")==0) replacement="//@faults";
                for(auto &c:allowed) replacement+=(c==*allowed.begin()?" ":", ")+c;
                J edit{{"range",old.range()},{"newText",replacement}};
                fixes.emplace_back(at(fn).pos.line,J{{"kind","quickfix"},{"title","Replace annotation with "+replacement},
                    {"edit",J{{"changes",J{{uri,J::array({edit})}}}}}});
            }
        }
    }
    Document(int v,string text,string path):version(v),source(move(text)),uri(move(path)) {
        lex(); index(); indexExports();
        localIssues=diagnostics.arr.size();
    }
    int tokenAt(int line,int col) const {
        for(int i=0;i<n;i++) {
            auto &t=at(i);
            if(t.pos.line==line&&t.pos.col<=col&&col<t.end.col) return i;
        }
        return -1;
    }
    // Only produce a versioned edit for a local with a unique spelling
    // throughout a single parsed function. Refuse complex binding constructs
    // rather than guessing at pattern, closure or interpolated references.
    J renameLocal(int i, const string &uri, const J &newName, bool prepare) const {
        const auto *symbol=resolve(i);
        if(!valid || !symbol || symbol->start==0 || (symbol->kind!=4&&symbol->kind!=5) ||
           docs.obj.count(w(i)) || w(i)=="_" || !symbol->owner.empty())
            throw invalid_argument("Expected an unambiguous local name");
        auto &name=newName.str;
        if(!prepare && (newName.tag!='s'||name.empty()||name.size()>256||!alpha(name[0])||
                !all_of(name.begin(),name.end(),ident)||name=="_"||docs.obj.count(name)))
            throw invalid_argument("Invalid or reserved identifier");
        if(imported.count({"",w(i)})||(!prepare&&imported.count({"",name})))
            throw invalid_argument("Name collides with an import");
        int start=-1,stop=-1;
        for(auto [fn,body]:bodies) {
            if(fn<symbol->token && symbol->token<at(body).peer) {
                if(start>=0) throw invalid_argument("Nested declaration");
                start=fn;
                stop=at(body).peer;
            }
        }
        if(start<0 || at(start).parent!=-1)
            throw invalid_argument("Unsupported declaration scope");
        for(auto &s:symbols) {
            if(s.token==symbol->token) continue;
            if((s.start==0 || (s.token>=start&&s.token<=stop)) &&
               (w(s.token)==w(i)||(!prepare&&w(s.token)==name)))
                throw invalid_argument("Name collision");
        }
        J edits=J::array();
        for(int j=start;j<=stop;j++) {
            if(one(w(j),{"match","|","||","=>","tether","anchor","provide","channel"})||
                    (at(j).kind==7&&w(j).find("${")!=string::npos))
                throw invalid_argument("Complex binding scope");
            if(!prepare&&w(j)==name&&name!=w(i))throw invalid_argument("Name collision");
            if(w(j)!=w(i))continue;
            if(resolve(j)!=symbol || (j!=symbol->token &&
                    (one(w(j-1),{".","::",":","->"})||one(w(j+1),{":","::"}))))
                throw invalid_argument("Ambiguous name");
            if(!prepare) edits.arr.push_back(J{{"range",at(j).range()},{"newText",name}});
            if(edits.arr.size()>1024)throw length_error("ResponseLimit");
        }
        if(prepare) return J{{"range",at(i).range()},{"placeholder",w(i)}};
        J td{{"uri",uri},{"version",version}};
        return J{{"documentChanges",J::array({J{{"textDocument",td},{"edits",move(edits)}}})}};
    }
    J complete(int line,int col) const {
        int i=0;
        while(i<n&&(at(i).pos.line<line||(at(i).pos.line==line&&at(i).pos.col<col))) ++i;
        string prefix,owner;
        if(i>0&&at(i-1).kind==5&&at(i-1).end.line==line&&col<=at(i-1).end.col) {
            --i; prefix=w(i).substr(0,col-at(i).pos.col);
        }
        if(one(w(i-1),{".","::"})) owner=ownerAt(i);
        auto &words=one(w(0),{"spell","domain","system"})?spell:standard;
        map<string,int> labels;
        if(one(w(i-1),{"import","access"})) {
            J choices=J::array();
            for(auto &[module,unit]:modules)
                if(unit&&unit!=this&&unit->valid&&module.substr(0,prefix.size())==prefix)
                    choices.arr.push_back(J{{"label",string(module)},{"kind",9}});
            return J{{"isIncomplete",false},{"items",move(choices)}};
        }
        if(owner.empty()) {
            for(auto &k:words.arr) labels[k.str]=14;
            for(auto &[key,d]:docs.obj)
                if(d.arr[0].integer()>0) labels[key]=d.arr[0].integer()==1?3:7;
            labels["fn"]=14;
        }
        for(auto &[name,ref]:imported) {
            if(ref.symbol&&name.first==owner&&(owner.empty()||!lookup(owner,0)))
                labels[name.second]=ref.symbol->kind==1?3:ref.symbol->kind==11?5:7;
        }
        for(auto &s:symbols)
            if(s.owner==owner&&i>=s.start&&i<=s.stop) labels[w(s.token)]=s.kind==1?3:s.kind==11?5:6;
        J list=J::array();
        for(auto &[key,kind]:labels) if(key.compare(0,prefix.size(),prefix)==0)
            list.arr.push_back(J{{"label",key},{"kind",kind}});
        return J{{"isIncomplete",false},{"items",move(list)}};
    }
    string signature(const Symbol &s) const {
        int first=s.token-1;
        if(one(w(first-1),{"pub","manifest","export","grant","extern"}))--first;
        int args=findWord(s.token+1,"(",s.token+128);
        if(args<0||at(args).peer<0)return "";
        int stop=at(args).peer+1;
        if(w(stop)=="->") {
            stop+=2;
            if(w(stop)=="("&&at(stop).peer>stop) {
                stop=after(stop);
                if(w(stop)=="->")stop+=2;
            }
        }
        string result;
        for(int j=first;j<min(stop,n);++j) {
            if(result.size()>512||at(j).kind==7||w(j).find('`')!=string::npos)return "";
            if(j!=first&&!one(w(j),{"(",")",":",",","<",">","::"})&&!one(w(j-1),{"(","<","::"}))result+=' ';
            if(j==s.token&&!s.owner.empty())result+=s.owner+"::";
            result+=w(j);
        }
        return "```runelle\n"+result+"\n```";
    }
    J hover(int i) const {
        auto &doc=docs[w(i)].arr;
        auto ref=target(i);
        auto s=ref.symbol;
        string md;
        if(!doc.empty()) md=doc[1].str;
        else if(s&&s->kind==1) {
            md=ref.doc->signature(*s);
            auto effects=ref.doc->effectSummary.find(s->token);
            if(effects!=ref.doc->effectSummary.end())md+="\n\n**Effects**"+effects->second;
        }
        else if(s) md=s->detail+" "+(s->owner.empty()?"":s->owner+"::")+w(i)+(s->type.empty()?"":" : "+s->type);
        if(s&&ref.doc!=this) {
            md="Module `"+ref.doc->module+"`\n\n"+md;
        }
        if(md.empty())return {};
        return J{{"contents",J{{"kind","markdown"},{"value",md}}},{"range",at(i).range()}};
    }
    J semantic() const {
        J data=J::array();
        int index=0;
        Position prev;
        for(auto &t:tokens) {
            int kind=t.kind,mods=0;
            if(kind==5) {
                auto &doc=docs[t.word].arr;
                if(one(t.word,{"geis","ward","requires","ensures"})) kind=10;
                else if(!doc.empty()) {kind=doc[0].integer();mods=8;}
                else if(auto s=target(index).symbol) kind=s->kind;
                if(declaration.count(index)) mods|=1;
            }
            if(t.kind!=8) ++index;
            for(int x:{t.pos.line-prev.line,t.pos.line==prev.line?t.pos.col-prev.col:t.pos.col,
                       t.end.col-t.pos.col,kind,mods}) data.arr.emplace_back(x);
            prev=t.pos;
        }
        return J{{"data",move(data)}};
    }
    J location(const string &uri,int i) const {return J{{"uri",uri},{"range",at(i).range()}};}
    J names(const string &uri,string query="",bool workspace=false) const {
        J result=J::array();
        for(auto &s:symbols) {
            if(s.start>0||w(s.token).find(query)==string::npos) continue;
            int kind=s.kind==1?(s.owner.empty()?12:6):s.kind==12?10:s.kind==11?8:s.kind==3?23:13;
            J item{{"name",w(s.token)},{"kind",kind}};
            if(workspace) item["location"]=location(uri,s.token);
            else item["range"]=item["selectionRange"]=at(s.token).range();
            result.arr.push_back(move(item));
        }
        if(workspace||!n) return result;
        return J::array({J{{"name",uri.substr(uri.rfind('/')+1)},{"kind",1},{"detail",w(0)},
            {"range",rangeOf({},end)},{"selectionRange",at(0).range()},{"children",move(result)}}});
    }
    // In-memory Stage-6 layout, following tools/format/index.js. A second
    // scan is required before exposing edits to avoid merging code tokens.
    string layout() const {
        vector<bool> tight(n+1);
        for(int i=0;i<n;++i) {
            auto &k=w(i), &prev=w(i-1);
            if(k=="<"&&at(i-1).kind==5) {
                int depth=1;
                for(int j=i+1;j<min(i+256,n);j++) {
                    if(one(w(j),{"{","}",";","=","==","!=","&&","||","+","*","/","%"})||oneKind(j,6,7)) break;
                    if(w(j)=="<") ++depth;
                    if(w(j)==">"&&!--depth) {
                        if(j>i+1&&(isupper((unsigned char)prev[0])||one(w(i-2),{"struct","form","enum","element","fn","art","impl","grant","trait"})||
                            one(w(j+1),{"(","{","::"}))) {
                            tight[i]=tight[i+1]=tight[j]=true;
                            if(w(j+1)=="(") tight[j+1]=true;
                        }
                        break;
                    }
                }
            }
            if(k=="|"&&one(prev,{"","=","return","(","[","{",",",":",";","->","=>"})) {
                int j=findWord(i+1,"|",i+40);
                if(j>0&&one(w(j+1),{"->","{"})) tight[i+1]=tight[j]=true;
            }
            if(one(k,{"-","&"})&&(one(prev,{"","(","[","{",",",":",";","=","->","=>","+","-","*","/","%",
                "==","!=","<","<=",">",">=","&&","||","&","|","^","<<",">>","!","~","return","if","else","while","match","in","as"})))
                tight[i+1]=true;
            if(one(k,{",",";",":",")","]","?",".","::"})||one(prev,{"(","[",".","::","!","~"})||
                (prev=="{"&&k=="}")||(k=="["&&(at(i-1).kind==5||one(prev,{")","]"})))||
                (k=="("&&at(i-1).kind==5&&!one(prev,{"if","else","while","return","match","let","bind","const","rune","as","in","provide","channel","tether","anchor","requires","ensures"})))
                tight[i]=true;
        }
        size_t j=0,offset=0;
        int depth=0,idx=0;
        string out;
        for(int line=0;line<=end.line;line++) {
            size_t first=j;
            int indent=depth;
            while(j<tokens.size()&&tokens[j].pos.line==line&&one(tokens[j].word,{"}",")","]"})) {--indent;++j;}
            j=first;
            while(j<tokens.size()&&tokens[j].pos.line==line) {
                auto &t=tokens[j];
                if(j==first) out.append(size_t(max(0,indent))*2,' ');
                else if(t.kind==8||tokens[j-1].kind==8||!tight[idx]) out+=' ';
                out+=t.word;
                if(t.kind!=8) ++idx;
                if(one(t.word,{"{","(","["}))++depth;
                if(one(t.word,{"}",")","]"}))--depth;
                ++j;
            }
            if(line<end.line) {
                offset=source.find_first_of("\r\n",offset);
                out+=source[offset++];
                if(source[offset-1]=='\r'&&offset<source.size()&&source[offset]=='\n') out+=source[offset++];
            }
            if(out.size()>messageLimit/2) return source;
        }
        return out;
    }
    bool oneKind(int i,int a,int b)const{return at(i).kind==a||at(i).kind==b;}
    J format() const {
        if(!valid) return J::array();
        auto out=layout();
        if(out==source) return J::array();
        Document check(version,out,"");
        if(check.tokens.size()!=tokens.size()||check.layout()!=out) return J::array();
        for(size_t i=0;i<tokens.size();++i)
            if(check.tokens[i].word!=tokens[i].word||check.tokens[i].kind!=tokens[i].kind) return J::array();
        return J::array({J{{"range",rangeOf({},end)},{"newText",move(out)}}});
    }
};

bool receive(string &body) {
    string header;
    char c;
    while(cin.get(c)) {
        header+=c;
        if(header.size()>8192) return false;
        if(header.size()>=4&&header.compare(header.size()-4,4,"\r\n\r\n")==0) break;
    }
    if(!cin)return false;
    size_t length=0;
    bool seen=false;
    istringstream fields(header);
    string line;
    while(getline(fields,line)) {
        auto colon=line.find(':');
        if(colon==string::npos) continue;
        string key=line.substr(0,colon);
        for(char &k:key)k=char(tolower((unsigned char)k));
        if(key!="content-length")continue;
        size_t i=line.find_first_not_of(" \t",colon+1);
        if(seen||i==string::npos||!digit(line[i])) return false;
        seen=true;
        while(i<line.size()&&digit(line[i])) {
            length=10*length+line[i++]-'0';
            if(length>messageLimit)return false;
        }
        if(line.find_first_not_of(" \t\r",i)!=string::npos)return false;
    }
    if(!seen)return false;
    body.resize(length);
    return bool(cin.read(body.data(),length));
}
void send(J msg) {
    msg["jsonrpc"]="2.0";
    auto body=msg.dump();
    if(body.size()>messageLimit) throw length_error("ResponseLimit");
    cout<<"Content-Length: "<<body.size()<<"\r\n\r\n"<<body<<flush;
}
void error(const J &id,int code,const string &message) {
    send(J{{"id",id},{"error",J{{"code",code},{"message",message}}}});
}

const J hello=J::parse(R"({
    "serverInfo":{"name":"runelle-lsp","version":"2.0.0"},
    "capabilities":{
        "textDocumentSync":{"openClose":true,"change":1,"save":{"includeText":false}},
        "hoverProvider":true,"definitionProvider":true,"referencesProvider":true,
        "completionProvider":{"triggerCharacters":[".",":"]},
        "documentSymbolProvider":true,"workspaceSymbolProvider":true,
        "documentFormattingProvider":true,"codeActionProvider":{"codeActionKinds":["quickfix"]}
    }
})");

struct Server {
    map<string,Document> buffers, snapshots;
    map<string,Document *> active;
    bool moduleRename=false, incomplete=false;

    // Only startup arguments can grant access. The caller supplies trusted
    // local files in a stable directory. No URI in a message is a path.
    void snapshot(const string &arg) {
        namespace fs=std::filesystem;
        auto path=fs::u8path(arg);
        if(snapshots.size()>=8||arg.size()>1024||!path.is_absolute()||
           path.extension()!=".runelle"||path!=path.lexically_normal())
            throw invalid_argument("Module path");
#ifdef _WIN32
        if(path.root_name().string().size()!=2||arg.find(':',2)!=string::npos)
            throw invalid_argument("Local drive required");
#endif
        for(auto part=path;part!=path.root_path();part=part.parent_path())
            if(fs::is_symlink(fs::symlink_status(part)))throw invalid_argument("Module link");
        constexpr size_t limit=262144;
        if(!fs::is_regular_file(path)||fs::file_size(path)>limit)
            throw invalid_argument("Module file");
        ifstream file(path,ios::binary);
        string source(limit+1,'\0');
        file.read(source.data(),source.size());
        if(!file.eof()||file.bad()||file.gcount()>static_cast<streamsize>(limit))
            throw invalid_argument("Module read");
        source.resize(file.gcount());
        if(source.find('\0')!=string::npos)throw invalid_argument("Module bytes");
        string uri="file://";
#ifdef _WIN32
        uri+='/';
#endif
        const char *hex="0123456789ABCDEF";
        for(unsigned char c:path.generic_u8string()) {
            if(isalnum(c)||c=='-'||c=='_'||c=='.'||c=='~'||c=='/'||c==':')uri+=char(c);
            else {uri+='%';uri+=hex[c>>4];uri+=hex[c&15];}
        }
        Document doc(-1,move(source),uri);
        if(!doc.valid||doc.module.empty()||doc.exported.empty())
            throw invalid_argument("Expected an exported module");
        for(auto &[key,other]:snapshots)
            if(other.module==doc.module)throw invalid_argument("Duplicate module");
        snapshots.emplace(uri,move(doc));
    }
    bool ready=false,shutdown=false,effects=true,rename=false;
    void publish(const string &uri,int version,const J &issues) {
        send(J{{"method","textDocument/publishDiagnostics"},
            {"params",J{{"uri",uri},{"version",version},{"diagnostics",issues}}}});
    }
    // An open URI replaces the entire snapshot, even if its module name changes.
    void refresh(const string &changed) {
        map<string,const Document *> modules;
        for(auto &[uri,doc]:buffers) {
            if(!doc.module.empty()) {
                auto [it,first]=modules.emplace(doc.module,&doc);
                if(!first)it->second=nullptr;
            }
        }
        active.clear();
        for(auto &[uri,doc]:buffers)active.emplace(uri,&doc);
        for(auto &[uri,doc]:snapshots)
            if(!incomplete&&!buffers.count(uri)&&modules.emplace(doc.module,&doc).second)
                active.emplace(uri,&doc);
        map<string,string> previous;
        for(auto &[uri,unit]:active) {
            auto &doc=*unit;
            if(doc.version>=0)previous[uri]=doc.diagnostics.dump();
            doc.link(modules);
            doc.check();
        }
        if(effects) {
            Document::Graph graph;
            Document::Work queue;
            for(auto &[uri,unit]:active)unit->collectEffects(graph,queue);
            for(size_t i=0;i<queue.size();++i) {
                auto [site,name]=queue[i];
                auto &callee=graph.at(site);
                for(auto caller:callee.callers)
                    Document::record(graph,queue,caller,name,callee.origin.at(name));
            }
            for(auto &[uri,unit]:active)unit->checkEffects(graph);
        }
        auto opened=buffers.find(changed);
        if(opened!=buffers.end())publish(changed,opened->second.version,opened->second.diagnostics);
        for(auto &[uri,doc]:buffers) {
            if(uri!=changed&&previous[uri]!=doc.diagnostics.dump())publish(uri,doc.version,doc.diagnostics);
        }
    }
    void configure(const J &settings) {
        const J &option=settings["enableEffectDiagnostics"];
        if(option.tag!='b'||effects==(option.str=="true"))return;
        effects=option.str=="true";
        // No open document has an empty URI. Refresh only changed diagnostics,
        // preserving the buffer versions supplied by the client.
        refresh("");
    }
    void notify(const string &method,const J &p) {
        if(method=="workspace/didChangeConfiguration") {
            configure(p["settings"]["runelle"]["lsp"]);
            return;
        }
        auto &td=p["textDocument"];
        auto &uri=td["uri"].str;
        if(uri.empty()||uri.size()>4096)return;
        auto it=buffers.find(uri);
        if(method=="textDocument/didClose") {
            buffers.erase(uri);
            refresh(uri);
            send(J{{"method","textDocument/publishDiagnostics"},
                {"params",J{{"uri",uri},{"diagnostics",J::array()}}}});
            return;
        }
        if(method=="textDocument/didSave") {
            if(it!=buffers.end()) publish(uri,it->second.version,it->second.diagnostics);
            return;
        }
        int version=td["version"].integer();
        if(version<0)return;
        const J *text=&td["text"];
        if(method=="textDocument/didChange") {
            auto &changes=p["contentChanges"].arr;
            if(it==buffers.end()||version<=it->second.version||changes.empty())return;
            if(changes.back().obj.count("range"))return; // negotiated full synchronization
            text=&changes.back()["text"];
        } else if(method!="textDocument/didOpen") return;
        if(text->tag!='s')return;
        if(it!=buffers.end()) {
            if(version<=it->second.version)return;
            buffers.erase(it);
        }
        try {
            size_t total=text->str.size();
            size_t tokens=0;
            for(auto &entry:buffers) {
                total+=entry.second.source.size();
                tokens+=entry.second.tokens.size();
            }
            if(buffers.size()>=64||total>4*messageLimit)throw length_error("DocumentLimit");
            Document next(version,text->str,uri);
            if(tokens+next.tokens.size()>131072) throw length_error("DocumentLimit");
            buffers.emplace(uri,move(next));
        } catch(const length_error &) {
            // An untracked open document could mask a snapshot or reference
            // an export. Fail closed for these features until restart.
            incomplete=true;
            refresh(uri);
            publish(uri,version,J::array({J{{"range",rangeOf({},{})},{"code","Limit"},
                {"message","Native editor document limit exceeded"},{"severity",1}}}));
            return;
        }
        refresh(uri);
    }
    // Closed-world opt-in. Only plain exported functions and direct
    // calls/selectors can participate. Never issue unversioned file edits.
    J renameExport(const Document &doc,int i,Document::Target ref,const J &p,bool prepare) const {
        const auto &old=doc.w(i);
        const auto &next=p["newName"];
        const auto &name=next.str;
        if(incomplete||!snapshots.empty()||ref.doc->module.empty()||!ref.symbol->owner.empty()||
           !ref.doc->exported.count(ref.symbol->token)||!ref.doc->bodies.count(ref.symbol->token)||
           docs.obj.count(old)||old=="_"||old.find("r6_")==0)
            throw invalid_argument("Expected open exported function");
        if(!prepare&&(next.tag!='s'||name.empty()||name.size()>256||!alpha(name[0])||
           !all_of(name.begin(),name.end(),ident)||docs.obj.count(name)||name=="_"||
           name.find("r6_")==0||name==old))throw invalid_argument("Invalid function name");
        J changes=J::array();
        int count=0;
        const auto &versions=p["openVersions"];
        if(p.obj.count("openVersions")&&(versions.tag!='o'||versions.obj.size()!=buffers.size()))
            throw runtime_error("ContentModified");
        for(auto &[path,unit]:buffers) {
            if(p.obj.count("openVersions")&&versions[path].integer()!=unit.version)
                throw runtime_error("ContentModified");
            if(!unit.valid||!unit.diagnostics.arr.empty()||
               (!unit.module.empty()&&!unit.modules.at(unit.module)))
                throw invalid_argument("Unresolved open workspace");
            J edits=J::array();
            for(int j=0;j<unit.n;++j) {
                auto &word=unit.w(j);
                if((!prepare&&word==name)||one(word,{"match","|","||","=>","tether","anchor","provide","channel"})||
                   (unit.at(j).kind==7&&word.find("$")!=string::npos))
                    throw invalid_argument("Collision or complex binding");
                if(word!=old)continue;
                bool declaration=&unit==ref.doc&&j==ref.symbol->token;
                if(unit.target(j).symbol!=ref.symbol||(!declaration&&!unit.importTokens.count(j)&&
                   (unit.w(j+1)!="("||one(unit.w(j-1),{".","::"}))))
                    throw invalid_argument("Ambiguous function reference");
                if(++count>1024)throw length_error("ResponseLimit");
                edits.arr.push_back(J{{"range",unit.at(j).range()},{"newText",name}});
            }
            if(!edits.arr.empty())changes.arr.push_back(J{
                {"textDocument",J{{"uri",path},{"version",unit.version}}},{"edits",move(edits)}});
        }
        if(prepare)return J{{"range",doc.at(i).range()},{"placeholder",old}};
        return J{{"documentChanges",move(changes)}};
    }
    J query(const string &method,const J &p) {
        if(method=="workspace/symbol") {
            J result=J::array();
            for(auto &[uri,unit]:active) {
                auto names=unit->names(uri,p["query"].str,true);
                for(auto &name:names.arr) {
                    if(result.arr.size()>=128)return result;
                    result.arr.push_back(move(name));
                }
            }
            return result;
        }
        auto &td=p["textDocument"];
        auto &uri=td["uri"].str;
        auto it=buffers.find(uri);
        if(it==buffers.end())return {};
        const auto &doc=it->second;
        if(td.obj.count("version")&&td["version"].integer()!=doc.version)throw runtime_error("ContentModified");
        int line=p["position"]["line"].integer(),col=p["position"]["character"].integer();
        if(method=="textDocument/documentSymbol")return doc.names(uri);
        if(method=="textDocument/completion")return doc.complete(line,col);
        if(method=="textDocument/semanticTokens/full")return doc.semantic();
        if(method=="textDocument/formatting")return doc.format();
        if(method=="textDocument/codeAction") {
            J result=J::array();
            int start=p["range"]["start"]["line"].integer(), end=p["range"]["end"]["line"].integer();
            for(const auto &[at,fix]:doc.fixes)
                if(at>=start&&at<=end)result.arr.push_back(fix);
            return result;
        }
        int i=doc.tokenAt(line,col);
        if(method=="textDocument/hover")return doc.hover(i);
        auto ref=doc.target(i);
        if(one(method,{"textDocument/prepareRename","textDocument/rename"})) {
            bool prepare=method=="textDocument/prepareRename";
            if(moduleRename&&ref.symbol&&ref.symbol->kind==1)
                return renameExport(doc,i,ref,p,prepare);
            return doc.renameLocal(i,uri,p["newName"],prepare);
        }
        if(method=="textDocument/definition")
            return ref.symbol?ref.doc->location(ref.doc->uri,ref.symbol->token):J();
        J result=J::array();
        if(ref.symbol)for(auto &[path,ptr]:active) {
            const auto &unit=*ptr;
            if(&unit!=ref.doc&&ref.doc->module.empty())continue;
            for(int j=0;j<unit.n;j++) {
                if(unit.w(j)!=doc.w(i)||unit.target(j).symbol!=ref.symbol) continue;
                if(&unit==ref.doc&&ref.symbol->token==j&&p["context"]["includeDeclaration"].str!="true") continue;
                result.arr.push_back(unit.location(path,j));
                if(result.arr.size()>2048)throw length_error("ResponseLimit");
            }
        }
        return result;
    }
    void dispatch(const J &msg) {
        const auto &method=msg["method"].str;
        const auto &id=msg["id"],&p=msg["params"];
        bool request=msg.obj.count("id");
        if(msg["jsonrpc"].str!="2.0"||msg["method"].tag!='s'||(request&&id.tag!='s'&&id.tag!='n')||id.str.size()>4096)
            return error({},-32600,"InvalidRequest");
        if(!request) {
            if(ready&&!shutdown)notify(method,p);
            return;
        }
        J result;
        if(shutdown)return error(id,-32600,"Shutdown");
        if(method=="initialize") {
            if(ready)return error(id,-32600,"Already initialized");
            configure(p["initializationOptions"]);
            ready=true; result=hello;
            const J &support=p["capabilities"]["workspace"]["workspaceEdit"]["documentChanges"];
            rename=support.tag=='b'&&support.str=="true";
            if(rename)result["capabilities"]["renameProvider"]=J{{"prepareProvider",true}};
            result["capabilities"]["semanticTokensProvider"]=J{{"legend",legend},{"full",true}};
        } else if(!ready) return error(id,-32002,"ServerNotInitialized");
        else if(method=="shutdown")shutdown=true;
        else if(rename&&one(method,{"textDocument/prepareRename","textDocument/rename"})) result=query(method,p);
        else if(one(method,{"workspace/symbol","textDocument/definition","textDocument/references",
            "textDocument/hover","textDocument/semanticTokens/full","textDocument/completion",
            "textDocument/formatting","textDocument/codeAction","textDocument/documentSymbol"})) result=query(method,p);
        else return error(id,-32601,"MethodNotFound");
        send(J{{"id",id},{"result",move(result)}});
    }
};
}

int main(int argc,char **argv) {
#ifdef _WIN32
    _setmode(_fileno(stdin),_O_BINARY);
    _setmode(_fileno(stdout),_O_BINARY);
#endif
    if(argc==2&&string(argv[1])=="--version") {cout<<"runelle2-lsp 2.0.0\n";return 0;}

    ios::sync_with_stdio(false);
    cin.tie(nullptr);
    Server server;
    try {
        for(int i=1;i<argc;++i) {
            string arg=argv[i];
            if(i==1&&arg=="--stdio")continue;
            if(arg=="--open-module-rename")server.moduleRename=true;
            else if(arg=="--module"&&i+1<argc)server.snapshot(argv[++i]);
            else return 1;
        }
        server.refresh("");
    } catch(const exception &) {return 2;}
    string body;
    while(receive(body)) {
        J msg;
        try {msg=J::parse(body);}
        catch(const runtime_error &) {error({},-32700,"ParseError");continue;}
        const J &request=msg;
        if(request["method"].str=="exit"&&!msg.obj.count("id"))return server.shutdown?0:1;
        try {server.dispatch(msg);}
        catch(const invalid_argument &e) {error(request["id"],-32602,e.what());}
        catch(const length_error &) {error(request["id"],-32603,"ResponseLimit");}
        catch(const runtime_error &) {error(request["id"],-32801,"ContentModified");}
    }
    return server.shutdown?0:1;
}
