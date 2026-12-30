// Test only. Bound both the number of frames and the exact caller budget.
// The descriptor is a literal from the independently parsed declaration.
#include <stdint.h>
#include <stdio.h>
#include <string.h>
extern uint64_t runpair(uint64_t, const uint8_t *, uint8_t *);
static const uint8_t expected[]={DESCRIPTOR};
static int admitted(const uint8_t *f){
  uint32_t version,length;
  memcpy(&version,f,4); memcpy(&length,f+4,4);
  unsigned n=f[11],end=12+8*n;
  if(version!=1 || length>256 || f[8]!=3 || f[9]!=sizeof expected ||
     f[10]!=8 || n>8 || length!=end-8+sizeof expected)return 0;
  if(memcmp(f+end,expected,sizeof expected))return 0;
  for(unsigned j=0;j<n;j++){
    uint32_t flag; memcpy(&flag,f+12+8*j,4);
    if(flag>1)return 0;
  }
  for(unsigned j=8+length;j<264;j++)if(f[j])return 0;
  return 1;
}
int main(void){
  for(unsigned i=0;i<FRAMES;i++){
    _Alignas(16) uint8_t snapshot[296],owned[296],scratch[112];
    memset(snapshot,0xaa,sizeof snapshot);
    if(fread(snapshot+16,1,264,stdin)!=264 || !admitted(snapshot+16))return 2;
    memcpy(owned,snapshot,sizeof owned);
    for(unsigned j=0;j<=MAX_VISITS+2;j++)for(unsigned high=0;high<2;high++){
      uint64_t fuel=j<=MAX_VISITS?j:9998+j-MAX_VISITS;
      if(high)fuel|=UINT64_C(0xabcdefff00000000);
      memset(scratch,0xff,sizeof scratch);
      uint64_t word=runpair(fuel,owned+16,scratch+16);
      if(memcmp(owned,snapshot,sizeof owned))return 3;
      for(unsigned k=0;k<16;k++)if(scratch[k]!=255||scratch[96+k]!=255)return 4;
      if(fwrite(&word,8,1,stdout)!=1 || fwrite(scratch+16,80,1,stdout)!=1)return 5;
    }
  }
  return getchar()==EOF?0:6;
}
