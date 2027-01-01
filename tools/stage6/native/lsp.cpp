// Native Stage-6 LSP. Input is restricted to client-supplied open buffers.
#include "json.hpp"
#include "lsp-catalog.hpp"
#include <algorithm>
#include <cctype>
#include <iostream>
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
    J diagnostics=J::array(), fixes=J::array();
    int n=0;
    bool valid=true;

    const Token &at(int i) const {
        static const Token empty{};
        return (i<0||i>=n)?empty:tokens[code[i]];
    }
    const string &w(int i) const { return at(i).word; }
    int after(int i) const { return at(i).peer>i?at(i).peer+1:i+1; }
    void diag(const Token &t,string codeName,string message) {
        if (codeName=="Syntax") valid=false;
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
            if (bad) diag(tok,"Syntax","Unterminated string");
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
        auto it=receivers.find(at(i).parent);
        return it!=receivers.end()&&w(i+1)==":"?it->second:"";
    }
    const Symbol *resolve(int i) const {
        if (i<0||i>=n||at(i).kind!=5) return nullptr;
        auto it=declaration.find(i);
        if(it!=declaration.end()) return &symbols[it->second];
        return lookup(w(i),i,ownerAt(i));
    }
    void index() {
        // Map nominal owners before indexing nested method declarations.
        for(int i=0;i<n;i++) {
            auto &k=w(i);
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
            if(one(k,{"fn","art"})&&at(i+1).kind==5) {
                int args=findWord(i+2,"(",i+50);
                if(args<0||at(args).peer<0) continue;
                int close=at(args).peer;
                auto r=receivers.find(at(i).parent);
                string owner=r==receivers.end()?"":r->second;
                if(!owner.empty()) operations[owner].insert(w(i+1));
                add(i+1,1,w(close+1)=="->"?w(close+2):"",owner);
                if(w(i-1)=="extern"||(!owner.empty()&&w(close+3)=="}")) continue;
                int body=findWord(close+1,"{",close+40);
                if(body<0||at(body).parent!=at(i).parent) continue;
                for(int j=args+1;j<close;j=after(j)) {
                    if(at(j).kind==5&&(w(j+1)==":"||w(j)=="self"))
                        add(j,4,w(j)=="self"?owner:w(j+2),"",args,at(body).peer);
                }
            }
            if(one(k,{"let","bind","const","rune"})) {
                int j=i+1+(w(i+1)=="mut");
                add(j,5,w(j+1)==":"?w(j+2):"","",at(i).parent<0?0:j,stop);
            }
            if(one(k,{"tether","anchor"})) {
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
    void check(const string &uri,bool effects) {
        for(int i=0;i<n;i++) {
            if(one(w(i),{"provide","channel"})&&operations.count(w(i+1))&&w(i+2)=="{") {
                for(int j=i+3;j<at(i+2).peer;j=after(j)) {
                    if(w(j+1)==":"&&!operations[w(i+1)].count(w(j)))
                        diag(at(j),"UnknownServiceOp","Unknown service operation "+w(j));
                }
            }
            if(w(i)=="match"&&w(i+2)=="{") {
                auto s=resolve(i+1);
                if(!s||!variants.count(s->type)||at(i+2).peer<0) continue;
                auto missing=variants[s->type];
                for(int j=i+3;j<at(i+2).peer;j=after(j)) {
                    if(j!=i+3&&w(j-1)!=",") continue;
                    if(w(j)=="_") {missing.clear();break;}
                    missing.erase(w(w(j+1)=="::"?j+2:j));
                }
                if(!missing.empty()) diag(at(i),"NonExhaustiveMatch","Missing variant "+*missing.begin());
            }
            if(!effects||!one(w(i),{"fn","art"})||code[i]==0) continue;
            auto &ann=tokens[code[i]-1];
            if(ann.kind!=8||ann.word.size()>1024||ann.pos.line+1!=at(i).pos.line) continue;
            istringstream input(ann.word);
            string mode,cap;
            input>>mode;
            if(!one(mode,{"//@pure","//@needs"})) continue;
            set<string> declared,needed;
            while(input>>cap) {
                if(cap.back()==',')cap.pop_back();
                declared.insert(cap);
            }
            int body=findWord(i+1,"{",i+128);
            if(body<0) continue;
            for(int j=body+1;j<at(body).peer;j++) {
                auto &doc=docs[w(j)].arr;
                if(w(j+1)=="("&&doc.size()>2)
                    for(auto &c:doc[2].arr) if(!declared.count(c.str)) needed.insert(c.str);
            }
            if(needed.empty()||fixes.arr.size()>=100) continue;
            auto reason=mode=="//@pure"?"PureViolation":"UndeclaredCapability";
            diag(ann,reason,"Runtime call requires "+*needed.begin());
            declared.insert(needed.begin(),needed.end());
            string replacement="//@needs";
            for(auto &c:declared) replacement+=(replacement=="//@needs"?" ":", ")+c;
            J edit{{"range",ann.range()},{"newText",replacement}};
            fixes.arr.push_back(J{{"kind","quickfix"},{"title","Replace annotation with "+replacement},
                {"edit",J{{"changes",J{{uri,J::array({edit})}}}}}});
        }
    }
    Document(int v,string text,const string &uri,bool effects):version(v),source(move(text)) {
        lex(); index(); check(uri,effects);
    }
    int tokenAt(int line,int col) const {
        for(int i=0;i<n;i++) {
            auto &t=at(i);
            if(t.pos.line==line&&t.pos.col<=col&&col<t.end.col) return i;
        }
        return -1;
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
        if(owner.empty()) {
            for(auto &k:words.arr) labels[k.str]=14;
            for(auto &[key,d]:docs.obj)
                if(d.arr[0].integer()>0) labels[key]=d.arr[0].integer()==1?3:7;
            labels["fn"]=14;
        }
        for(auto &s:symbols)
            if(s.owner==owner&&i>=s.start&&i<=s.stop) labels[w(s.token)]=s.kind==1?3:s.kind==11?5:6;
        J list=J::array();
        for(auto &[key,kind]:labels) if(key.compare(0,prefix.size(),prefix)==0)
            list.arr.push_back(J{{"label",key},{"kind",kind}});
        return J{{"isIncomplete",false},{"items",move(list)}};
    }
    J hover(int i) const {
        auto &doc=docs[w(i)].arr;
        auto s=resolve(i);
        string md;
        if(!doc.empty()) md=doc[1].str;
        else if(s) md=s->detail+" "+(s->owner.empty()?"":s->owner+"::")+w(i)+(s->type.empty()?"":" : "+s->type);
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
                else if(auto s=resolve(index)) kind=s->kind;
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
        Document check(version,out,"",false);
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
    map<string,Document> buffers;
    bool ready=false,shutdown=false,effects=true;
    void publish(const string &uri,int version,const J &issues) {
        send(J{{"method","textDocument/publishDiagnostics"},
            {"params",J{{"uri",uri},{"version",version},{"diagnostics",issues}}}});
    }
    void notify(const string &method,const J &p) {
        auto &td=p["textDocument"];
        auto &uri=td["uri"].str;
        if(uri.empty()||uri.size()>4096)return;
        auto it=buffers.find(uri);
        if(method=="textDocument/didClose") {
            buffers.erase(uri);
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
        if(it!=buffers.end())buffers.erase(it);
        try {
            size_t total=text->str.size();
            size_t tokens=0;
            for(auto &entry:buffers) {
                total+=entry.second.source.size();
                tokens+=entry.second.tokens.size();
            }
            if(buffers.size()>=64||total>4*messageLimit)throw length_error("DocumentLimit");
            Document next(version,text->str,uri,effects);
            if(tokens+next.tokens.size()>131072) throw length_error("DocumentLimit");
            auto doc=buffers.emplace(uri,move(next)).first;
            publish(uri,version,doc->second.diagnostics);
        } catch(const length_error &) {
            publish(uri,version,J::array({J{{"range",rangeOf({},{})},{"code","Limit"},
                {"message","Native editor document limit exceeded"},{"severity",1}}}));
        }
    }
    J query(const string &method,const J &p) {
        if(method=="workspace/symbol") {
            J result=J::array();
            for(auto &[uri,doc]:buffers) {
                auto names=doc.names(uri,p["query"].str,true);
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
            for(const auto &fix:doc.fixes.arr) {
                int at=fix["edit"]["changes"][uri].arr[0]["range"]["start"]["line"].integer();
                if(at>=start&&at<=end)result.arr.push_back(fix);
            }
            return result;
        }
        int i=doc.tokenAt(line,col);
        if(method=="textDocument/hover")return doc.hover(i);
        auto sym=doc.resolve(i);
        if(method=="textDocument/definition")return sym?doc.location(uri,sym->token):J();
        J result=J::array();
        if(sym)for(int j=0;j<doc.n;j++) {
            if(doc.resolve(j)==sym&&(sym->token!=j||p["context"]["includeDeclaration"].str=="true"))
                result.arr.push_back(doc.location(uri,j));
            if(result.arr.size()>2048)throw length_error("ResponseLimit");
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
            effects=p["initializationOptions"]["enableEffectDiagnostics"].str!="false";
            ready=true; result=hello;
            result["capabilities"]["semanticTokensProvider"]=J{{"legend",legend},{"full",true}};
        } else if(!ready) return error(id,-32002,"ServerNotInitialized");
        else if(method=="shutdown")shutdown=true;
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
    if(argc>1&&(argc!=2||string(argv[1])!="--stdio"))return 1;
    ios::sync_with_stdio(false);
    cin.tie(nullptr);
    Server server;
    string body;
    while(receive(body)) {
        J msg;
        try {msg=J::parse(body);}
        catch(const runtime_error &) {error({},-32700,"ParseError");continue;}
        const J &request=msg;
        if(request["method"].str=="exit"&&!msg.obj.count("id"))return server.shutdown?0:1;
        try {server.dispatch(msg);}
        catch(const length_error &) {error(request["id"],-32603,"ResponseLimit");}
        catch(const runtime_error &) {error(request["id"],-32801,"ContentModified");}
    }
    return server.shutdown?0:1;
}
