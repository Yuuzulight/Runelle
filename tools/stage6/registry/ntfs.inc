// Included inside client.cpp's anonymous namespace. Trusted local ancestors
// and no hostile same-account writers are required, as for the POSIX store.
struct win_handle {
    HANDLE h;
    explicit win_handle(HANDLE v):h(v) { check(h && h!=INVALID_HANDLE_VALUE,"store open failed"); }
    win_handle(const win_handle&)=delete;
    ~win_handle(){ CloseHandle(h); }
};

struct local_memory {
    void* p=nullptr;
    ~local_memory(){ if(p) LocalFree(p); }
};

struct identity {
    std::vector<unsigned char> info;
    PSID user;
    identity() {
        HANDLE token=nullptr;
        check(OpenProcessToken(GetCurrentProcess(),TOKEN_QUERY,&token),"missing account");
        win_handle close(token);
        DWORD size=0;
        GetTokenInformation(token,TokenUser,nullptr,0,&size);
        info.resize(size);
        check(GetTokenInformation(token,TokenUser,info.data(),size,&size),"missing account SID");
        user=reinterpret_cast<TOKEN_USER*>(info.data())->User.Sid;
    }
};

// Elevated tokens can default to the Administrators group as owner.
// Assign the actual account and a protected, inheritable owner-only DACL
// at creation. Never adjust ownership or permissions on an existing entry.
struct private_attributes {
    local_memory descriptor;
    SECURITY_ATTRIBUTES value{};
    explicit private_attributes(bool directory) {
        static const identity account;
        LPWSTR raw=nullptr;
        check(ConvertSidToStringSidW(account.user,&raw),"missing account SID");
        local_memory owner{raw};
        std::wstring acl=L"O:"+std::wstring(raw)+L"D:P(A;";
        acl+=directory?L"OICI":L"";
        acl+=L";FA;;;"+std::wstring(raw)+L")";
        check(ConvertStringSecurityDescriptorToSecurityDescriptorW(
            acl.c_str(),SDDL_REVISION_1,&descriptor.p,nullptr),"cannot construct owner ACL");
        value={sizeof(SECURITY_ATTRIBUTES),descriptor.p,FALSE};
    }
};

SECURITY_ATTRIBUTES* attributes(bool directory) {
    static private_attributes folder(true),file(false);
    return directory?&folder.value:&file.value;
}

void inspect(HANDLE h,bool directory,bool private_acl=true) {
    BY_HANDLE_FILE_INFORMATION meta{};
    check(GetFileType(h)==FILE_TYPE_DISK && GetFileInformationByHandle(h,&meta) &&
          !(meta.dwFileAttributes&FILE_ATTRIBUTE_REPARSE_POINT) &&
          bool(meta.dwFileAttributes&FILE_ATTRIBUTE_DIRECTORY)==directory &&
          (directory || meta.nNumberOfLinks==1),"unsafe store entry");
    if (!private_acl) return;
    static const identity account;
    local_memory security;
    PSID owner=nullptr;
    PACL acl=nullptr;
    void* raw=nullptr;
    check(GetSecurityInfo(h,SE_FILE_OBJECT,OWNER_SECURITY_INFORMATION|DACL_SECURITY_INFORMATION,
          &owner,nullptr,&acl,nullptr,&security.p)==ERROR_SUCCESS,"cannot query entry ACL");
    check(owner && EqualSid(account.user,owner),"private owner ACL required: foreign owner");
    check(acl && acl->AceCount==1 &&
          GetAce(acl,0,&raw),"private owner ACL required: unexpected ACE count");
    const auto ace=static_cast<ACCESS_ALLOWED_ACE*>(raw);
    check(ace->Header.AceType==ACCESS_ALLOWED_ACE_TYPE &&
          !(ace->Header.AceFlags&INHERIT_ONLY_ACE) &&
          EqualSid(account.user,const_cast<DWORD*>(&ace->SidStart)) &&
          (!directory || (ace->Header.AceFlags&3)==3),"private owner ACL required: trustee or inheritance");
}

constexpr DWORD nofollow=FILE_FLAG_OPEN_REPARSE_POINT|FILE_FLAG_BACKUP_SEMANTICS;
void private_dir(const fs::path& p,bool private_acl=true) {
    win_handle f(CreateFileW(p.c_str(),FILE_READ_ATTRIBUTES|READ_CONTROL,
                 FILE_SHARE_READ|FILE_SHARE_WRITE,nullptr,OPEN_EXISTING,nofollow,nullptr));
    inspect(f.h,true,private_acl);
}

void check_root(const fs::path& p) {
    const auto drive=p.root_path();
    wchar_t type[32]={};
    check(p.is_absolute() && drive.native().size()==3 && p!=drive &&
          GetDriveTypeW(drive.c_str())==DRIVE_FIXED &&
          GetVolumeInformationW(drive.c_str(),nullptr,0,nullptr,nullptr,nullptr,type,32) &&
          wcscmp(type,L"NTFS")==0,"local NTFS volume required");
    auto part=drive;
    for(const auto& component:p.relative_path()) {
        const auto s=component.native();
        check(!s.empty() && s.back()!=L'.' && s.back()!=L' ' &&
              s.find_first_of(L":~")==std::wstring::npos,"unsafe store path");
        part/=component;
        private_dir(part,part==p);
    }
    SECURITY_DESCRIPTOR_CONTROL control{};
    DWORD revision=0;
    local_memory sd;
    win_handle root(CreateFileW(p.c_str(),READ_CONTROL,FILE_SHARE_READ|FILE_SHARE_WRITE,
                              nullptr,OPEN_EXISTING,nofollow,nullptr));
    check(GetSecurityInfo(root.h,SE_FILE_OBJECT,DACL_SECURITY_INFORMATION,
          nullptr,nullptr,nullptr,nullptr,&sd.p)==ERROR_SUCCESS &&
          GetSecurityDescriptorControl(sd.p,&control,&revision) &&
          (control&SE_DACL_PROTECTED),"protected root ACL required");
}

string read_file(const fs::path& p,size_t limit) {
    win_handle f(CreateFileW(p.c_str(),GENERIC_READ,FILE_SHARE_READ,nullptr,OPEN_EXISTING,nofollow,nullptr));
    inspect(f.h,false);
    LARGE_INTEGER length{};
    check(GetFileSizeEx(f.h,&length) && length.QuadPart>=0 &&
          static_cast<uint64_t>(length.QuadPart)<=limit,"oversized store file");
    string bytes(static_cast<size_t>(length.QuadPart),'\0');
    DWORD n=0;
    check(ReadFile(f.h,bytes.data(),static_cast<DWORD>(bytes.size()),&n,nullptr) &&
          n==bytes.size(),"short store read");
    return bytes;
}

void save(const fs::path& p,const string& bytes) {
    win_handle f(CreateFileW(p.c_str(),GENERIC_WRITE|GENERIC_READ,0,attributes(false),CREATE_NEW,
                            FILE_FLAG_OPEN_REPARSE_POINT|FILE_FLAG_WRITE_THROUGH,nullptr));
    inspect(f.h,false);
    DWORD n=0;
    check(WriteFile(f.h,bytes.data(),static_cast<DWORD>(bytes.size()),&n,nullptr) &&
          n==bytes.size() && FlushFileBuffers(f.h),"store write failed");
}

using Files=std::vector<std::pair<string,string>>;

// Do not treat a security failure as permission to repair. A link, foreign
// ACL or unexpected entry must be removed by the owner before recovery.
bool contents_match(const fs::path& object,const Files& files) {
    auto tree=object/"src";
    private_dir(tree);
    std::set<fs::path> expected;
    for(const auto& item:files) {
        auto p=fs::path(item.first).make_preferred();
        for(;!p.empty();p=p.parent_path()) expected.insert(p);
    }
    for(auto& entry:fs::directory_iterator(object))
        check(entry.path()==tree || entry.path()==object/"archive","unexpected object entry");
    for(auto& entry:fs::recursive_directory_iterator(tree)) {
        const auto p=entry.path();
        check(expected.erase(p.lexically_relative(tree))==1,"unexpected package entry");
        win_handle f(CreateFileW(p.c_str(),GENERIC_READ,FILE_SHARE_READ,nullptr,OPEN_EXISTING,nofollow,nullptr));
        BY_HANDLE_FILE_INFORMATION info{};
        check(GetFileInformationByHandle(f.h,&info),"cannot inspect source");
        inspect(f.h,(info.dwFileAttributes&FILE_ATTRIBUTE_DIRECTORY)!=0);
    }
    if(!expected.empty()) return false;
    bool match=true;
    for(const auto& [name,bytes]:files)
        if(read_file(tree/name,16*1024*1024)!=bytes) match=false;
    return match;
}

void create_dir(const fs::path& path) {
    check(CreateDirectoryW(path.c_str(),attributes(true)),"cannot create store directory");
    private_dir(path);
}

string generation_id() {
    unsigned char random[16];
    check(RAND_bytes(random,sizeof random)==1,"generation id unavailable");
    return rn::sha256(string(reinterpret_cast<char*>(random),sizeof random)).substr(0,32);
}
