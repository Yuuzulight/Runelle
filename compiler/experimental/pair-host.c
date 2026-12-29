// Test only. Each little-endian record is two signed i32s and an i64 oracle.
#define _POSIX_C_SOURCE 200809L
#include <stdint.h>
#include <stdio.h>
#include <time.h>
#include <string.h>
#include <stddef.h>
typedef struct { int32_t a,b; int64_t expected; } Record;
_Static_assert(sizeof(Record)==16 && offsetof(Record,expected)==8,"record ABI");
extern int64_t pairi32(int32_t,int32_t);
extern int64_t probe(int32_t,int32_t);
static int64_t now(void) {
  struct timespec t;
  if (clock_gettime(CLOCK_MONOTONIC,&t)) return -1;
  return t.tv_sec*1000000000LL+t.tv_nsec;
}
int main(int argc,char **argv) {
  Record records[256];
  if (argc==1) { puts("ready"); return 0; }
  if (argc!=2) return 1;
#ifdef PARTITION_BATCH
  if (!strcmp(argv[1],"grid")) {
    int count=0;
    for (int groups=1;groups<=255;groups++) {
      for (int atoms=groups;atoms<=8192;atoms++) {
        int expected=0;
        for (int units=groups*4;units<=atoms;units*=2) expected++;
        if (pairi32(atoms,groups)!=expected || probe(atoms,groups)!=expected) return 7;
        count++;
      }
    }
    printf("%d\n",count);
    return 0;
  }
#endif
  size_t n=fread(records,1,sizeof records,stdin);
  if (!n || n%sizeof(Record) || getchar()!=EOF || ferror(stdin)) return 2;
  n/=sizeof(Record);
  if (!strcmp(argv[1],"verify")) {
    for (size_t i=0;i<n;i++) {
      Record r=records[i];
      if (probe(r.a,r.b)!=r.expected || pairi32(r.a,r.b)!=r.expected) return 3;
    }
    printf("%zu\n",n);
    return 0;
  }
  if (strcmp(argv[1],"batch") || n!=256) return 4;
  int64_t start=now();
  uint64_t sum=0;
#if defined(CURSOR_BATCH) || defined(PARTITION_BATCH)
  const int passes=2048;
#elif defined(LEAF_BATCH)
  const int passes=16384;
#else
  const int passes=256;
#endif
  for (int j=0;j<passes;j++) for (size_t i=0;i<n;i++) {
    Record r=records[i];
    int64_t actual=pairi32(r.a,r.b);
    if (actual!=r.expected) return 5;
    sum+=(uint64_t)actual;
  }
  int64_t end=now();
  if (start<0 || end<=start) return 6;
  printf("%llu %lld\n",(unsigned long long)sum,(long long)(end-start));
  return 0;
}
