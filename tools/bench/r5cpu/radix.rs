// Same checked eight passes and handle lifetime as stdlib/stage6/sort.runelle.
extern "C" {
    fn r6_alloc(bytes: u64) -> u64;
    fn r6_len(h: u64) -> u64;
    fn r6_tether_ptr(h: u64) -> usize;
    fn r6_tether_exit(h: u64) -> i64;
    fn r6_copy(dst: u64, off: u64, src: u64, pos: u64, len: u64) -> i64;
    fn r6_free(h: u64) -> i64;
    fn _exit(code: i32) -> !;
}

// Raw slots avoid creating slices over unwritten scratch. The driver supplies
// exclusive aligned input. Each allocation stays pinned until the passes finish.
struct Words(*mut u64, u64);
impl Words {
    unsafe fn tether(h: u64) -> Self {
        let ptr = r6_tether_ptr(h) as *mut u64;
        Self(ptr, r6_len(h) / 8)
    }
    unsafe fn slot(&self, i: u64) -> *mut u64 {
        if i >= self.1 { _exit(2) }
        self.0.add(i as usize)
    }
}
fn plus(x: u64, y: u64) -> u64 {
    (x as i64).checked_add(y as i64).unwrap_or_else(|| unsafe { _exit(3) }) as u64
}

#[no_mangle]
pub unsafe extern "C" fn radix_sort_u64(arr: u64, n: i64) -> i64 {
    if n < 0 { _exit(2) }
    if n <= 1 { return 0 }
    let len = n as u64;
    let bytes = len.wrapping_mul(8);
    if r6_len(arr) < bytes { _exit(2) }
    let tmp = r6_alloc(bytes);
    let counts = r6_alloc(256 * 8);
    let mut src = Words::tether(arr);
    let mut dst = Words::tether(tmp);
    let c = Words::tether(counts);
    let mut in_arr = true;
    for pass in 0..8 {
        let shift = pass * 8;
        for b in 0..256 { *c.slot(b) = 0; }
        for i in 0..len {
            let v = c.slot((*src.slot(i) >> shift) & 255);
            *v = plus(*v, 1);
        }
        if *c.slot((*src.slot(0) >> shift) & 255) == len { continue }
        let mut sum = 0;
        for b in 0..256 {
            let v = c.slot(b);
            let old = *v;
            *v = sum;
            sum = plus(sum, old);
        }
        for i in 0..len {
            let raw = *src.slot(i);
            let pos = c.slot((raw >> shift) & 255);
            *dst.slot(*pos) = raw;
            *pos = plus(*pos, 1);
        }
        std::mem::swap(&mut src, &mut dst);
        in_arr = !in_arr;
    }
    r6_tether_exit(counts);
    r6_tether_exit(tmp);
    r6_tether_exit(arr);
    if !in_arr { r6_copy(arr, 0, tmp, 0, bytes); }
    r6_free(counts);
    r6_free(tmp);
    0
}
