// Private Linux SysV caller lowering for the checked socket profile only.
// No reentrant callback between admission and consuming a refused owner.
#include <stdint.h>
typedef int64_t (*Role)(uint64_t);
extern int64_t __real_loop_add_socket_v2(uint64_t,Role,Role,int64_t,uint64_t,int64_t);
extern int64_t r6_net_drop_owned_v2(uint64_t);

int64_t __wrap_loop_add_socket_v2(uint64_t scope, Role step, Role cleanup,
                                  int64_t ctx, uint64_t owner, int64_t ms) {
    int64_t idx = __real_loop_add_socket_v2(scope,step,cleanup,ctx,owner,ms);
    if (idx < 0) (void)r6_net_drop_owned_v2(owner);
    return idx;
}
