// Numeric adaptation of Argos Media::command. See ../calendar/Argos.NOTICE.
#include <stdint.h>
int64_t pairi32(int32_t key,int32_t focus) {
  if(key==37) return 0;
  if(key==39) return 2;
  if(key==13 || key==32) return focus>=0 && focus<3 ? focus : 1;
  return -1;
}
