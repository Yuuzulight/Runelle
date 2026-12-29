// Trusted fixed synthetic measurement host; process startup is excluded.
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <stddef.h>
#include <inttypes.h>
#include <io.h>
#include <fcntl.h>
#include <string.h>
typedef struct { int32_t a,b; int64_t expected; } Record;
_Static_assert(sizeof(Record)==16 && offsetof(Record,expected)==8,"record ABI");
extern int64_t pairi32(int32_t,int32_t);
int main(int argc,char **argv) {
  Record records[256]; LARGE_INTEGER start,end,freq;
  if(argc!=2 || _setmode(_fileno(stdin),_O_BINARY)==-1)return 1;
  size_t bytes=fread(records,1,sizeof records,stdin);
  if(!bytes || bytes%sizeof(Record) || getchar()!=EOF || ferror(stdin))return 2;
  size_t n=bytes/sizeof(Record);
  if(strcmp(argv[1],"verify")==0){
    for(size_t i=0;i<n;i++)if(pairi32(records[i].a,records[i].b)!=records[i].expected)return 3;
    printf("%zu\n",n);return 0;
  }
  if(strcmp(argv[1],"batch")||n!=256)return 4;
  if(!QueryPerformanceFrequency(&freq)||!QueryPerformanceCounter(&start))return 6;
  uint64_t sum=0;
  for(int j=0;j<16384;j++)for(size_t i=0;i<n;i++){
    Record r=records[i];int64_t actual=pairi32(r.a,r.b);
    if(actual!=r.expected)return 5;
    sum+=(uint64_t)actual;
  }
  if(!QueryPerformanceCounter(&end)||end.QuadPart<=start.QuadPart)return 6;
  printf("%" PRIu64 " %" PRId64 " %" PRId64 "\n",sum,(int64_t)(end.QuadPart-start.QuadPart),(int64_t)freq.QuadPart);
  return 0;
}
