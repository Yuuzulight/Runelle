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

static int check(unsigned i) {
    const unsigned char *image = images[i];
    const wchar_t *names[] = {L"muladd.dll",L"mulmul.dll",L"addadd.dll",L"addmul.dll"};
    wchar_t path[MAX_PATH];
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
    REQUIRE(FreeLibrary(mod) && CloseHandle(lock) && DeleteFileW(path));
    printf("%ls ok=%u nan=%u inf=%u inner=%u outer=%u MXCSR=270\n",
        names[i],counts[0],counts[1],counts[2],counts[3],counts[4]);
    return 0;
}

int main(int argc,char **argv) {
    SYSTEM_INFO info;
    GetNativeSystemInfo(&info);
    REQUIRE(argc==1 && info.wProcessorArchitecture==PROCESSOR_ARCHITECTURE_AMD64);
    for (unsigned i=0;i<4;i++) REQUIRE(check(i)==0);
    puts("PASS Windows x64 loader 1080/1080");
    return 0;
}
