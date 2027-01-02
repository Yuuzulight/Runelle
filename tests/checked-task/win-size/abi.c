// Linux x64 only. Drive the two pinned COFF function bodies using MS register ABI.
#include <stdint.h>
#include <stdlib.h>
#define MS __attribute__((ms_abi))
extern MS int64_t wrap(int64_t, int64_t, int64_t, int64_t);
MS void r6_abort(int code) { _Exit(code); }

int main(int argc, char **argv) {
    if (argc > 1) {
        switch (argv[1][0]) {
            case 's': wrap(0,0,1,INT64_MIN); break;
            case 'a': wrap(INT64_MAX,1,0,0); break;
            case 'm': wrap(0,2,0,INT64_MAX); break;
            case 'r': wrap(INT64_MAX,0,0,1); break;
        }
        return 1;
    }
    for (int a=-4; a<=4; a++)
        for (int b=-4; b<=4; b++)
            for (int c=-4; c<=4; c++)
                for (int d=-4; d<=4; d++)
                    if (wrap(a,b,c,d) != (d-c)*(b+a)+a) return 1;
    return wrap(INT64_MAX,0,1,1)!=INT64_MAX || wrap(INT64_MIN,0,1,1)!=INT64_MIN;
}
