#include "sample.h"
#include <assert.h>
#include <stddef.h>
#include <stdio.h>
#ifdef _WIN32
#include <windows.h>
#else
#include <dlfcn.h>
#include <pthread.h>
#endif

static void exercise(void) {
    for (int n = 0; n < 100; ++n) {
        int64_t result = -7;
        /* Errors raised two frames below the export must leave output alone. */
        assert(rn6_x(INT64_MAX, 2, &result) == 3 && result == -7);
        assert(rn6_x(0, INT64_MAX, &result) == 2 && result == -7);
        assert(rn6_x(20, 21, &result) == 0 && result == 42);
    }
}

#ifdef _WIN32
static DWORD WINAPI worker(LPVOID arg) {
    (void)arg;
    exercise();
    return 0;
}
#else
static void *worker(void *arg) {
    (void)arg;
    exercise();
    return NULL;
}
#endif

int main(void) {
#ifdef _WIN32
    HMODULE lib = GetModuleHandleA("sample.dll");
    assert(lib && GetProcAddress(lib, "rn6_answer"));
    assert(!GetProcAddress(lib, "r6i_answer") && !GetProcAddress(lib, "r6_abort"));
    HANDLE thread = CreateThread(NULL, 0, worker, NULL, 0, NULL);
    assert(thread);
    exercise();
    assert(WaitForSingleObject(thread, 10000) == WAIT_OBJECT_0);
    CloseHandle(thread);
#else
    assert(dlsym(RTLD_DEFAULT, "rn6_answer"));
    assert(!dlsym(RTLD_DEFAULT, "r6i_answer") && !dlsym(RTLD_DEFAULT, "r6_abort"));
    pthread_t thread;
    assert(pthread_create(&thread, NULL, worker, NULL) == 0);
    exercise();
    assert(pthread_join(thread, NULL) == 0);
#endif
    int64_t wide = 0;
    int32_t narrow = 9;
    uint64_t u = 3;
    float f = 0;
    double d = 0;
    assert(rn6_answer(NULL) == 2);
    assert(rn6_answer(&wide) == 0 && wide == 42);
    assert(rn6_guard(0) == 2 && rn6_guard(1) == 0);
    assert(rn6_x(9007199254740993LL, -9007199254740992LL, &wide) == 0 && wide == 2);
    assert(rn6_eighth(7,2,3,4,5,6,7,35,&wide) == 0 && wide == 42);
    assert(rn6_quotient(INT32_MIN, -1, &narrow) == 3 && narrow == 9);
    assert(rn6_quotient(1, 0, &narrow) == 3 && narrow == 9);
    assert(rn6_quotient(-7, 2, &narrow) == 0 && narrow == -3);
    assert(rn6_unsigned_inc(UINT64_MAX, &u) == 0 && u == 0);
    assert(rn6_half(1.25f, &f) == 0 && f == 0.625f);
    assert(rn6_mixed(-2, 0.5f, 3, 0.25, &d) == 0 && d == 1.75);
    puts("cdylib native call OK");
    return 0;
}
