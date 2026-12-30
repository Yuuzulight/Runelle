#if !defined(_M_X64) || defined(_M_ARM64EC)
#error Native Windows x64 required
#endif
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <xmmintrin.h>

typedef struct { uint32_t a,b,c; int64_t expected; } Vector;
typedef int64_t (*Evaluate)(uint32_t,uint32_t,uint32_t);
#include "fixtures.h"

#define REQUIRE(x) do { if (!(x)) { fprintf(stderr,"gate line %d error %lu\n", \
    __LINE__,GetLastError()); return 1; } } while (0)

typedef struct { unsigned plan; uint32_t words[16]; int64_t expected; unsigned line; } Case;
#include "trees.h"
static Evaluate leaf[4];
static HMODULE loaded[4];
static HANDLE locks[4];
static wchar_t paths[4][MAX_PATH];

static int check(unsigned i) {
    const unsigned char *image = images[i];
    const wchar_t *names[] = {L"muladd.dll",L"mulmul.dll",L"addadd.dll",L"addmul.dll"};
    wchar_t *path = paths[i];
    DWORD n = GetFullPathNameW(names[i],MAX_PATH,path,NULL);
    REQUIRE(n && n < MAX_PATH);
    HANDLE out = CreateFileW(path,GENERIC_WRITE,0,NULL,CREATE_NEW,FILE_ATTRIBUTE_NORMAL,NULL);
    REQUIRE(out != INVALID_HANDLE_VALUE);
    REQUIRE(WriteFile(out,image,3072,&n,NULL) && n==3072);
    REQUIRE(CloseHandle(out));
    HANDLE lock = CreateFileW(path,GENERIC_READ,FILE_SHARE_READ,NULL,OPEN_EXISTING,
                              FILE_FLAG_OPEN_REPARSE_POINT,NULL);
    REQUIRE(lock != INVALID_HANDLE_VALUE);
    unsigned char file[3073];
    REQUIRE(ReadFile(lock,file,sizeof file,&n,NULL) && n==3072 && !memcmp(file,image,n));

    // Only inspect the fixed, byte-identical PE snapshot. One leaf, no entry or imports.
    const IMAGE_NT_HEADERS64 *pe = (const IMAGE_NT_HEADERS64 *)(file+128);
    REQUIRE(pe->Signature==IMAGE_NT_SIGNATURE && pe->FileHeader.Machine==IMAGE_FILE_MACHINE_AMD64);
    REQUIRE(pe->OptionalHeader.Magic==IMAGE_NT_OPTIONAL_HDR64_MAGIC &&
            !pe->OptionalHeader.AddressOfEntryPoint && pe->FileHeader.NumberOfSections==4);
    const IMAGE_SECTION_HEADER *text = IMAGE_FIRST_SECTION(pe);
    REQUIRE(text->VirtualAddress==4096 && text->PointerToRawData==1024 &&
            text->Characteristics==0x60000020);
    const IMAGE_EXPORT_DIRECTORY *ex = (const IMAGE_EXPORT_DIRECTORY *)(file+2048);
    REQUIRE(ex->NumberOfFunctions==1 && ex->NumberOfNames==1 &&
            ex->AddressOfFunctions==0x3028 && ex->AddressOfNames==0x302c &&
            !memcmp(file+0x828,"\x00\x10\x00\x00\x3b\x30\x00\x00\x00\x00",10) &&
            !memcmp(file+0x83b,"evaluate",9));
    for (unsigned j=0;j<226;j++) {
        unsigned byte = images[0][1024+j];
        if (j==0x75) byte = i<2 ? 0x59 : 0x58;
        if (j==0x9b) byte = (i&1) ? 0x59 : 0x58;
        REQUIRE(file[1024+j]==byte);
    }
    REQUIRE(!GetModuleHandleW(names[i]));
    HMODULE mod = LoadLibraryExW(path,NULL,LOAD_LIBRARY_SEARCH_SYSTEM32);
    REQUIRE(mod);
    Evaluate fn = (Evaluate)GetProcAddress(mod,"evaluate");
    REQUIRE((uintptr_t)fn==(uintptr_t)mod+4096 && !memcmp((const void*)fn,file+1024,226));
    unsigned counts[5]={0};
    for (unsigned j=0;j<270;j++) {
        const Vector *v = &rows[270*i+j];
        unsigned saved = _mm_getcsr();
        _mm_setcsr(0xffa1);
        unsigned before = _mm_getcsr();
        int64_t got = fn(v->a,v->b,v->c);
        unsigned after = _mm_getcsr();
        _mm_setcsr(saved);
        REQUIRE(before==0xffa1 && after==before && _mm_getcsr()==saved);
        if (got!=v->expected) {
            fprintf(stderr,"shape %u case %u got %lld expected %lld\n",i,j,got,v->expected);
            return 1;
        }
        counts[got<0 ? (unsigned)-got : 0]++;
    }
    leaf[i]=fn; loaded[i]=mod; locks[i]=lock;
    printf("%ls ok=%u nan=%u inf=%u inner=%u outer=%u MXCSR=270\n",
        names[i],counts[0],counts[1],counts[2],counts[3],counts[4]);
    return 0;
}

// All checks on the complete schedule precede loading. Plans have no
// pointers, user filenames, dynamic symbols or branch instructions.
static int validate(void) {
    for (unsigned k=0;k<134;k++) {
        const unsigned char *p=plans[k];
        REQUIRE(p[0]>=1 && p[0]<=16 && p[1]<=62);
        REQUIRE(p[2] < p[0]+p[1]);
        if (p[1]) REQUIRE(p[2]==p[0]+p[1]-1);
        for (unsigned j=0;j<p[1];j++) {
            const unsigned char *s=p+3+5*j;
            REQUIRE(s[0]==0 || s[0]==2);
            REQUIRE(s[1]<p[0]+j && s[2]<p[0]+j);
            REQUIRE(s[3] || s[4]);
        }
        for (unsigned j=3+5*p[1];j<313;j++) REQUIRE(p[j]==0);
    }
    for (unsigned i=0;i<4115;i++) REQUIRE(cases[i].plan<134);
    return 0;
}

static unsigned calls;
static int tree(const Case *v, unsigned index) {
    const unsigned char *p=plans[v->plan];
    uint32_t slots[78];
    int64_t result=0;
    unsigned line=0;
    for (unsigned i=0;i<p[0];i++) {
        uint32_t magnitude=v->words[i]&0x7fffffffU;
        if (magnitude>=0x7f800000U) {
            result=magnitude==0x7f800000U ? -2 : -1;
            goto done;
        }
        slots[i]=magnitude ? v->words[i] : 0;
    }
    for (unsigned j=0;j<p[1];j++) {
        const unsigned char *s=p+3+5*j;
        unsigned saved=_mm_getcsr();
        _mm_setcsr(0xffa1);
        unsigned before=_mm_getcsr();
        int64_t value=leaf[s[0]](slots[s[1]],slots[s[2]],0);
        unsigned after=_mm_getcsr();
        _mm_setcsr(saved);
        REQUIRE(before==0xffa1 && after==before && _mm_getcsr()==saved);
        calls++;
        if (value==-3) {
            result=-3;
            line=s[3]+256u*s[4];
            goto done;
        }
        // Finite inputs and a zero bias rule out every other negative status.
        REQUIRE(value>=0 && value<=UINT32_MAX && value!=0x80000000LL);
        REQUIRE(((uint32_t)value&0x7fffffffU)<0x7f800000U);
        slots[p[0]+j]=(uint32_t)value;
    }
    result=slots[p[2]];
done:
    if (result!=v->expected || line!=v->line) {
        fprintf(stderr,"case %u got %lld line %u expected %lld line %u\n",
                index,result,line,v->expected,v->line);
        return 1;
    }
    return 0;
}

int main(int argc,char **argv) {
    SYSTEM_INFO info;
    GetNativeSystemInfo(&info);
    REQUIRE(argc==1 && info.wProcessorArchitecture==PROCESSOR_ARCHITECTURE_AMD64);
    REQUIRE(validate()==0);
    for (unsigned i=0;i<4;i++) REQUIRE(check(i)==0);
    puts("PASS historical Windows x64 loader 1080/1080");
    unsigned counts[4]={0};
    for (unsigned i=0;i<4115;i++) {
        REQUIRE(tree(&cases[i],i)==0);
        int64_t value=cases[i].expected;
        REQUIRE(value>=-3);
        counts[value<0 ? (unsigned)-value : 0]++;
        if (i==4095) printf("PASS 4096 trees ok=%u nan=%u inf=%u overflow=%u\n",
                           counts[0],counts[1],counts[2],counts[3]);
    }
    for (unsigned i=0;i<4;i++) {
        REQUIRE(FreeLibrary(loaded[i]) && CloseHandle(locks[i]) && DeleteFileW(paths[i]));
    }
    printf("PASS 19 directed, %u tree leaf calls with exact MXCSR restoration\n",calls);
    return 0;
}
