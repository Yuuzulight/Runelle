// Test-only Node-API bridge. The cloud runtime exports these Node-API
// functions without shipping development headers. Linux x64 only.
#define _POSIX_C_SOURCE 200809L
#include <stdint.h>
#include <stddef.h>
#include <stdbool.h>
#include <string.h>
#include <time.h>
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
extern kernel extract, classic;
enum { frame_size=264, max_frames=32 };
typedef unsigned char frame[frame_size];

static value fail(env e) {
    napi_throw_error(e,NULL,"Invalid witness frame or result");
    return NULL;
}
static value number(env e,double x) {
    value v;
    return napi_create_double(e,x,&v) ? fail(e) : v;
}
static size_t unpack(env e,info args,frame *owned,size_t cap) {
    size_t argc=2,n,offset;
    value argv[2],storage;
    int type;
    bool ordinary;
    void *data;
    if (napi_get_cb_info(e,args,&argc,argv,NULL,NULL) || argc!=1 ||
        napi_get_typedarray_info(e,argv[0],&type,&n,&data,&storage,&offset) ||
        type!=1 || !data || !n || n>cap*frame_size || n%frame_size ||
        napi_is_arraybuffer(e,storage,&ordinary) || !ordinary) return 0;
    memcpy(owned,data,n);
    for (size_t i=0;i<n/frame_size;i++) {
        uint32_t version,len;
        memcpy(&version,owned[i],4);
        memcpy(&len,owned[i]+4,4);
        if (version!=1 || !len || len>256 || len%2) return 0;
        for (size_t j=8+len;j<frame_size;j++) if (owned[i][j]) return 0;
    }
    return n/frame_size;
}
static value scan(env e,info args) {
    frame owned;
    if (!unpack(e,args,&owned,1)) return fail(e);
    struct result r=extract(owned);
    uint32_t visits=r.counters, reads=r.counters>>32;
    if ((uint64_t)r.word>1 || visits>10000 || reads>256) return fail(e);
    return number(e,r.word+2*visits+32768*reads);
}

static uint64_t now(void) {
    struct timespec t;
    if (clock_gettime(CLOCK_MONOTONIC,&t)) return 0;
    return (uint64_t)t.tv_sec*1000000000+t.tv_nsec;
}
static value measure(env e,info args,kernel *fn) {
    frame owned[max_frames];
    size_t n=unpack(e,args,owned,max_frames);
    if (!n) return fail(e);
    uint64_t expected=0;
    for (size_t i=0;i<n;i++) {
        struct result a=extract(owned[i]), b=classic(owned[i]);
        if (a.word!=b.word || a.counters!=b.counters || (uint64_t)a.word>1 ||
            (!a.word && i+1!=n)) return fail(e);
        expected+=a.word+a.counters;
    }
    const size_t rounds=65536/n;
    uint64_t sum=0,start=now();
    for (size_t j=0;j<rounds;j++)
        for (size_t i=0;i<n;i++) {
            struct result r=fn(owned[i]);
            sum+=r.word+r.counters;
        }
    uint64_t end=now();
    if (!start || end<=start || sum!=expected*rounds) return fail(e);
    return number(e,(double)(end-start)/(rounds*n));
}
static value current(env e,info args) { return measure(e,args,extract); }
static value prior(env e,info args) { return measure(e,args,classic); }

value napi_register_module_v1(env e,value exports) {
    const char *names[]={"scan","current","prior"};
    callback funcs[]={scan,current,prior};
    for (int i=0;i<3;i++) {
        value fn;
        if (napi_create_function(e,names[i],strlen(names[i]),funcs[i],NULL,&fn) ||
            napi_set_named_property(e,exports,names[i],fn)) return fail(e);
    }
    return exports;
}
