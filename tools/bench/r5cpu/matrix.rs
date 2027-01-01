// SSE2 is baseline for x86-64. Keep raw pointers for potential aliases.
// r6_alloc gives aligned initialized memory; tethers span every access.
use std::arch::x86_64::*;
extern "C" {
    fn r6_tether_ptr(h: u64) -> usize;
    fn r6_len(h: u64) -> u64;
    fn r6_tether_exit(h: u64) -> i64;
    fn _exit(code: i32) -> !;
}

#[derive(Clone, Copy)]
struct Matrix(*mut f64, u64);

unsafe fn borrow(h: u64) -> Matrix {
    Matrix(r6_tether_ptr(h) as *mut f64, r6_len(h) / 8)
}

impl Matrix {
    // The unguarded specialization requires prechecked, nonwrapping
    // extents. Otherwise check the entire accessed lane group.
    unsafe fn at<const GUARD: bool>(self, i: u64, width: u64) -> *mut f64 {
        if GUARD && (i >= self.1 || width > self.1 - i) {
            _exit(2)
        }
        self.0.add(i as usize)
    }
}

unsafe fn mv<const G: bool>(a: Matrix, x: Matrix, o: Matrix, m: u64, k: u64) {
    for i in 0..m {
        let row = i.wrapping_mul(k);
        let mut acc = _mm_setzero_pd();
        let mut p = 0;
        while p + 2 <= k {
            let va = _mm_loadu_pd(a.at::<G>(row.wrapping_add(p), 2));
            let vx = _mm_loadu_pd(x.at::<G>(p, 2));
            acc = _mm_add_pd(acc, _mm_mul_pd(va, vx));
            p += 2;
        }
        let mut sum = _mm_cvtsd_f64(acc) + _mm_cvtsd_f64(_mm_unpackhi_pd(acc, acc));
        if p < k {
            sum += *a.at::<G>(row.wrapping_add(p), 1) * *x.at::<G>(p, 1);
        }
        *o.at::<G>(i, 1) = sum;
    }
}

#[no_mangle]
pub unsafe extern "C" fn linalg_matvec(ah: u64, xh: u64, oh: u64, rows: i64, cols: i64) -> i64 {
    if rows <= 0 || cols <= 0 { return -1 }
    let (m, k) = (rows as u64, cols as u64);
    let (a, x, o) = (borrow(ah), borrow(xh), borrow(oh));
    let (cells, wrap) = m.overflowing_mul(k);
    if cells > a.1 || k > x.1 || m > o.1 { _exit(2) }
    if wrap { mv::<true>(a, x, o, m, k) } else { mv::<false>(a, x, o, m, k) }
    r6_tether_exit(oh);
    r6_tether_exit(xh);
    r6_tether_exit(ah);
    0
}

unsafe fn mm<const G: bool>(a: Matrix, b: Matrix, o: Matrix, m: u64, n: u64, k: u64) {
    for i in 0..m {
        let row = i.wrapping_mul(n);
        for p in 0..k {
            let av = *a.at::<G>(i.wrapping_mul(k).wrapping_add(p), 1);
            let src = p.wrapping_mul(n);
            let mut j = 0;
            while j + 2 <= n {
                let vb = _mm_loadu_pd(b.at::<G>(src.wrapping_add(j), 2));
                let dst = o.at::<G>(row.wrapping_add(j), 2);
                let vo = _mm_loadu_pd(dst);
                _mm_storeu_pd(dst, _mm_add_pd(vo, _mm_mul_pd(_mm_set1_pd(av), vb)));
                j += 2;
            }
            if j < n {
                let dst = o.at::<G>(row.wrapping_add(j), 1);
                *dst += av * *b.at::<G>(src.wrapping_add(j), 1);
            }
        }
    }
}

#[no_mangle]
pub unsafe extern "C" fn linalg_matmul(
    ah: u64, bh: u64, oh: u64, rows: i64, cols: i64, inner: i64,
) -> i64 {
    if rows <= 0 || cols <= 0 || inner <= 0 { return -1 }
    let (m, n, k) = (rows as u64, cols as u64, inner as u64);
    let (a, b, o) = (borrow(ah), borrow(bh), borrow(oh));
    let (na, wa) = m.overflowing_mul(k);
    let (nb, wb) = k.overflowing_mul(n);
    let (no, wo) = m.overflowing_mul(n);
    if na > a.1 || nb > b.1 || no > o.1 { _exit(2) }
    std::ptr::write_bytes(o.0, 0, no as usize);
    if wa || wb || wo { mm::<true>(a, b, o, m, n, k) } else { mm::<false>(a, b, o, m, n, k) }
    r6_tether_exit(oh);
    r6_tether_exit(bh);
    r6_tether_exit(ah);
    0
}
