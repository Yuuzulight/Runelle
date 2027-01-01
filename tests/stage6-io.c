#define R6_NO_MAIN
#include "../bootstrap/linux/x64/stage6/runtime-stage6-vheap.c"
#include <assert.h>

static uint64_t text(const char *s) { return io_bytes(s,strlen(s)); }

static int64_t cancel_after_delay(int64_t arg) {
    r6_sleep_ms(120);
    return r6_atomic_store((uint64_t)arg,1);
}

int main(int argc,char **argv) {
    if (argc==2) {
#ifdef _WIN32
        _setmode(_fileno(stdout),_O_BINARY);
        _setmode(_fileno(stderr),_O_BINARY);
#endif
        if (!strcmp(argv[1],"close") || !strcmp(argv[1],"hold")) {
            fputs("partial",stdout);
            fflush(stdout);
            if (!strcmp(argv[1],"close")) {
                fclose(stdout);
                fclose(stderr);
            }
            r6_sleep_ms(5000);
            return 1;
        }
        if (!strcmp(argv[1],"over")) {
            for (int i=0;i<=IO_CAPTURE_LIMIT;i++) putchar(0);
            return 0;
        }
        assert(!strcmp(argv[1],"two words"));
        for (int i=0;i<131072;i++) fputc('E',stderr);
        fwrite("a\0b",1,3,stdout);
        return 23;
    }
    assert(argc==3);
    assert(!r6_random_bytes(-1) && !r6_random_bytes(16777217));
    uint64_t a=r6_random_bytes(64), b=r6_random_bytes(64);
    assert(a && b && r6_len(a)==64 && !r6_str_eq(a,b));
    r6_free(a); r6_free(b);
    uint64_t path=text(argv[1]), symbol=text("fixture"), absent=text("missing");
    uint64_t lib=r6_dlopen(path);
    assert(lib && r6_dl_has(lib,symbol)==1 && r6_dl_has(lib,absent)==0);
    assert(!r6_dlopen(absent) && r6_dlclose(path)==-1 && r6_file_close(lib)==-1);
    assert(r6_dlclose(lib)==0 && r6_dl_has(lib,symbol)==-1 && r6_dlclose(lib)==-1);
    uint64_t newer=r6_dlopen(path);
    assert(newer && newer!=lib && r6_dlclose(lib)==-1 && r6_dlclose(newer)==0);
    r6_free(path); r6_free(symbol); r6_free(absent);
    char arg[4096];
    size_t n=strlen(argv[0])+1;
    assert(n+10<sizeof(arg));
    memcpy(arg,argv[0],n);
    memcpy(arg+n,"two words",10);
    uint64_t h=io_bytes(arg,n+10), r=r6_spawn_capture(h);
    assert(r && r6_get64(r,0)==23 && r6_get64(r,1)==3 && r6_len(r)==19+131072);
    assert(r6_get8(r,16)=='a' && !r6_get8(r,17) && r6_get8(r,18)=='b');
    for (int i=0;i<131072;i++) assert(r6_get8(r,19+i)=='E');
    r6_free(r);
    uint64_t cancel = r6_atomic_new(1);
    assert(!r6_spawn_capture_timed(h,0,0));
    assert(!r6_spawn_capture_timed(h,86400001,0));
    assert(!r6_spawn_capture_timed(h,5000,cancel));
    r6_free(h);

    for (int i=0; i<2; ++i) {
        const char *mode = i ? "close" : "hold";
        memcpy(arg+n,mode,strlen(mode)+1);
        h=io_bytes(arg,n+strlen(mode)+1);
        uint64_t start=r6_clock_ns();
        assert(!r6_spawn_capture_timed(h,150,0));
        uint64_t elapsed=r6_clock_ns()-start;
        assert(elapsed>=150000000 && elapsed<3000000000ULL);
        r6_atomic_store(cancel,0);
        r6_thread_fn_t fn=cancel_after_delay;
        uintptr_t bits;
        memcpy(&bits,&fn,sizeof(bits));
        uint64_t thread=r6_thread_spawn((uint64_t)bits,(int64_t)cancel);
        start=r6_clock_ns();
        assert(!r6_spawn_capture_timed(h,10000,cancel));
        assert(r6_clock_ns()-start<3000000000ULL);
        assert(r6_atomic_load(cancel)==1 && !r6_thread_join(thread));
        r6_free(h);
    }
    r6_atomic_free(cancel);
#ifndef _WIN32
    assert(waitpid(-1,NULL,WNOHANG)==-1 && errno==ECHILD);
#endif
    memcpy(arg+n,"over",5);
    h=io_bytes(arg,n+5);
    assert(!r6_spawn_capture(h));
    r6_free(h);
    h=text(argv[2]);
    assert(!r6_spawn_capture(h));
    r6_free(h);
    return 0;
}
