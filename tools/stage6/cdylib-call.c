#include "sample.h"
#include "rn6_records.h"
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
        rnt6_reading_input r = {INT64_MAX, 1};
        rnt6_reading_output out = {7, -7};
        /* Second projection traps. Even the first field must stay untouched. */
        assert(rnt6_reading_call(r, &out) == 3 && out.v_accepted == 7 && out.v_score == -7);
        r.v_enabled = 2;
        assert(rnt6_reading_call(r, &out) == 2 && out.v_accepted == 7 && out.v_score == -7);
        r.v_enabled = 0;
        assert(rnt6_reading_call(r, &out) == 0 && out.v_accepted == 0 && out.v_score == INT64_MAX);
        r.v_value = 9007199254740992LL;
        r.v_enabled = 1;
        assert(rnt6_reading_call(r, &out) == 0 && out.v_accepted == 1 && out.v_score == 9007199254740993LL);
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
    assert(GetProcAddress(lib, "rnt6_reading_call"));
    assert(!GetProcAddress(lib, "r6i_answer") && !GetProcAddress(lib, "r6_abort"));
    HANDLE thread = CreateThread(NULL, 0, worker, NULL, 0, NULL);
    assert(thread);
    exercise();
    assert(WaitForSingleObject(thread, 10000) == WAIT_OBJECT_0);
    CloseHandle(thread);
#else
    assert(dlsym(RTLD_DEFAULT, "rn6_answer"));
    assert(dlsym(RTLD_DEFAULT, "rnt6_reading_call"));
    assert(!dlsym(RTLD_DEFAULT, "r6i_answer") && !dlsym(RTLD_DEFAULT, "r6_abort"));
    pthread_t thread;
    assert(pthread_create(&thread, NULL, worker, NULL) == 0);
    exercise();
    assert(pthread_join(thread, NULL) == 0);
#endif
    rnt6_scale_input scale = {-2, 0.5f, 3, 0.25};
    rnt6_scale_output total = {0};
    assert(rnt6_scale_call(scale, NULL) == 2);
    assert(rnt6_scale_call(scale, &total) == 0 && total.v_total == 1.75);
    rnt6_flag_input value = {4, 2};
    rnt6_flag_output flag = {9};
    assert(rnt6_flag_call(value, &flag) == 2 && flag.v_value == 9);
    value.v_divisor = 0;
    assert(rnt6_flag_call(value, &flag) == 3 && flag.v_value == 9);
    value.v_divisor = 4;
    assert(rnt6_flag_call(value, &flag) == 0 && flag.v_value == 1);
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
