// Untimed holdout for square matrices with shared handles. Preserve the
// library's order including the initial zeroing and per-row vector stores.
#include <stdint.h>
#include <assert.h>
#include <string.h>
typedef uint64_t U;
typedef int64_t I;
extern U r6_alloc(U), r6_tether_ptr(U), r6_vheap_live_handles(void), r6_vheap_live_bytes(void);
extern I r6_tether_exit(U), r6_free(U);
extern I linalg_matvec(U,U,U,I,I), linalg_matmul(U,U,U,I,I,I);

static void exercise(int vec, int n, int y, int z) {
    double expected[3][81];
    U h[3];
    U bytes = n*n*sizeof(double);
    for (int t=0; t<3; t++) {
        h[t] = r6_alloc(bytes);
        for (int i=0; i<n*n; i++) expected[t][i] = (i%7 - 3 + t) / 16.0;
        memcpy((void *)r6_tether_ptr(h[t]), expected[t], bytes);
        r6_tether_exit(h[t]);
    }
    double *a=expected[0], *b=expected[y], *out=expected[z];
    if (vec) {
        for (int i=0; i<n; i++) {
            double even=0, odd=0;
            int k=0;
            for (; k+2<=n; k+=2) {
                even += a[i*n+k]*b[k];
                odd += a[i*n+k+1]*b[k+1];
            }
            double sum = even+odd;
            if (k<n) sum += a[i*n+k]*b[k];
            out[i]=sum;
        }
        assert(linalg_matvec(h[0],h[y],h[z],n,n)==0);
    } else {
        memset(out,0,bytes);
        for (int i=0; i<n; i++) for (int k=0; k<n; k++) {
            double factor=a[i*n+k];
            for (int j=0; j<n; j++) out[i*n+j]+=factor*b[k*n+j];
        }
        assert(linalg_matmul(h[0],h[y],h[z],n,n,n)==0);
    }
    for (int t=0; t<3; t++) {
        assert(!memcmp(expected[t],(void *)r6_tether_ptr(h[t]),bytes));
        r6_tether_exit(h[t]);
        r6_free(h[t]);
    }
}

I runelle_stage6_entry(void) {
    for (int n=1; n<=9; n++) for (int v=0; v<2; v++) {
        exercise(v,n,0,0);
        exercise(v,n,0,2);
        exercise(v,n,1,0);
        exercise(v,n,1,1);
        exercise(v,n,1,2);
    }
    assert(!r6_vheap_live_handles() && !r6_vheap_live_bytes());
    return 0;
}
