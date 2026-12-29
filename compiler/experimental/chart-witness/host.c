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
extern int napi_create_double(env,double,value*);
extern int napi_throw_error(env,const char*,const char*);

struct result { int64_t word; uint64_t counters; };
typedef struct result kernel(const unsigned char *);
extern kernel extract;
enum { frame_size=264 };
typedef unsigned char frame[frame_size];

static value fail(env e) {
    napi_throw_error(e,NULL,"Invalid witness frame or result");
    return NULL;
}
static value number(env e,double x) {
    value v;
    return napi_create_double(e,x,&v) ? fail(e) : v;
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
static unsigned dimension(const unsigned char *p) {
    return (unsigned)p[0]<<24 | (unsigned)p[1]<<16 | (unsigned)p[2]<<8 | p[3];
}
static int chart_c(const unsigned char *p) {
    if (p[4]<24 || memcmp(p+8,"\211PNG\r\n\032\n",8)) return 0;
    for (int i=0;i<4;i++) if ((p[20+i]&127)!="IHDR"[i]) return 0;
    unsigned w=dimension(p+24), h=dimension(p+28);
    return w && h && w<=4096 && h<=4096 && w*h<=4000000;
}
extern int chart_rust(const unsigned char *);
static value check(env e,info args,int mode) {
    const unsigned char *data;
    frame owned;
    if (view(e,args,&data)!=sizeof owned) return fail(e);
    memcpy(owned,data,sizeof owned);
    uint32_t version,n;
    memcpy(&version,owned,4);
    memcpy(&n,owned+4,4);
    // The adapter supplies a present prefix only, at most 24 bytes.
    if (version!=1 || n>24) return fail(e);
    for (size_t i=8+n;i<sizeof owned;i++) if (owned[i]) return fail(e);
    if (mode==1) return number(e,chart_c(owned));
    if (mode==2) return number(e,chart_rust(owned));
    struct result r=extract(owned);
    uint32_t visits=r.counters,reads=r.counters>>32;
    if ((r.word!=0 && r.word!=1) || visits>10000 || reads>20) return fail(e);
    return number(e,mode==3?r.word+2*visits+32768*reads:r.word);
}
static value run(env e,info args) { return check(e,args,0); }
static value c(env e,info args) { return check(e,args,1); }
static value rust(env e,info args) { return check(e,args,2); }
static value record(env e,info args) { return check(e,args,3); }
value napi_register_module_v1(env e,value exports) {
    const char *names[]={"run","c","rust","record"};
    callback funcs[]={run,c,rust,record};
    for (size_t i=0;i<sizeof funcs/sizeof funcs[0];i++) {
        value fn;
        if (napi_create_function(e,names[i],strlen(names[i]),funcs[i],NULL,&fn) ||
            napi_set_named_property(e,exports,names[i],fn)) return fail(e);
    }
    return exports;
}
