// Test-only Node-API bridge. The cloud runtime exports these Node-API
// functions without shipping development headers. Linux x64 only.
#define _POSIX_C_SOURCE 200809L
#include <stdint.h>
#include <stddef.h>
#include <stdbool.h>
#include <string.h>
typedef struct napi_env__ *env;
typedef struct napi_value__ *value;
typedef struct napi_callback_info__ *info;
typedef value (*callback)(env,info);
extern int napi_get_cb_info(env,info,size_t*,value*,value*,void**);
extern int napi_get_typedarray_info(env,value,int*,size_t*,void**,value*,size_t*);
extern int napi_is_arraybuffer(env,value,bool*);
extern int napi_create_function(env,const char*,size_t,callback,void*,value*);
extern int napi_set_named_property(env,value,const char*,value);
extern int napi_create_buffer_copy(env,size_t,const void*,void**,value*);
extern int napi_throw_error(env,const char*,const char*);
#include "scan-host.h"
extern uint32_t classic(const struct input *,struct output *,uint32_t,uint32_t)
    __attribute__((visibility("hidden")));

static value fail(env e) {
    napi_throw_error(e,NULL,"Invalid witness frame or result");
    return NULL;
}
static size_t view(env e,info args,const unsigned char **bytes) {
    size_t argc=2,n,offset;
    value argv[2],storage;
    int type;
    bool ordinary;
    void *data;
    if (napi_get_cb_info(e,args,&argc,argv,NULL,NULL) || argc!=1 ||
        napi_get_typedarray_info(e,argv[0],&type,&n,&data,&storage,&offset) ||
        type!=1 || !data || !n ||
        napi_is_arraybuffer(e,storage,&ordinary) || !ordinary) return 0;
    *bytes=data;
    return n;
}
static unsigned u16(const unsigned char *p) { return p[0]+256u*p[1]; }

// Each call owns both frames. Return the exact ER01 bytes, including cleared
// records on ScanLimit. The common JS adapter validates them before use.
static value scan(env e,info args,bool single) {
    const unsigned char *src;
    if (view(e,args,&src)!=530) return fail(e);
    struct input in;
    memcpy(in.data,src,528);
    unsigned budget=u16(src+528);
    if (!valid(in.data) || budget>256 || (single && in.data[4]!=1)) return fail(e);
    struct guarded g;
    memset(&g,0xa5,sizeof g);
    if ((single?classic:extract)(&in,&g.out,budget,24)) return fail(e);
    for (unsigned j=0;j<17;j++)
        if (g.left[j]!=0xa5 || g.right[j]!=0xa5) return fail(e);
    if (memcmp(in.data,src,528)) return fail(e);
    value out;
    return napi_create_buffer_copy(e,128,g.out.data,NULL,&out) ? fail(e) : out;
}
static value single(env e,info args) { return scan(e,args,true); }
static value batch(env e,info args) { return scan(e,args,false); }
value napi_register_module_v1(env e,value exports) {
    value a,b;
    if (napi_create_function(e,"single",6,single,NULL,&a) ||
        napi_create_function(e,"batch",5,batch,NULL,&b) ||
        napi_set_named_property(e,exports,"single",a) ||
        napi_set_named_property(e,exports,"batch",b)) return fail(e);
    return exports;
}
