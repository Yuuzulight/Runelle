extern "C" {
    fn r6_tether_ptr(h: u64) -> usize;
    fn r6_len(h: u64) -> u64;
    fn r6_tether_exit(h: u64) -> i64;
    fn _exit(code: i32) -> !;
}

fn product(a: i64, b: i64) -> i64 {
    a.checked_mul(b).unwrap_or_else(|| unsafe { _exit(3) })
}

// Driver supplies aligned, initialized, immutable buffers with matching element types.
// Each borrow ends before releasing its tether. No references escape a call.
#[no_mangle]
pub unsafe extern "C" fn squared_error(h: u64, n: u64, level: i64) -> i64 {
    let ptr = r6_tether_ptr(h) as *const u8;
    if n > r6_len(h) { _exit(2) }
    let mut total = 0i64;
    for &x in std::slice::from_raw_parts(ptr, n as usize) {
        let d = (x as i64).checked_sub(level).unwrap_or_else(|| _exit(3));
        total = total.checked_add(product(d, d)).unwrap_or_else(|| _exit(3));
    }
    r6_tether_exit(h);
    total
}

#[no_mangle]
pub unsafe extern "C" fn count_events(h: u64, n: u64, required: u64, forbidden: u64) -> u64 {
    let ptr = r6_tether_ptr(h) as *const u8;
    if n > r6_len(h) { _exit(2) }
    let mut total = 0u64;
    for &x in std::slice::from_raw_parts(ptr, n as usize) {
        total += ((x as u64 & (required | forbidden)) == required) as u64;
    }
    r6_tether_exit(h);
    total
}

#[no_mangle]
pub unsafe extern "C" fn dsp_rms_f64(h: u64, n: i64) -> f64 {
    if n <= 0 { return 0.0 }
    let ptr = r6_tether_ptr(h) as *const f64;
    if n as u64 > r6_len(h) / 8 { _exit(2) }
    let mut iter = std::slice::from_raw_parts(ptr, n as usize).chunks_exact(2);
    let (mut a, mut b) = (0.0, 0.0);
    for pair in &mut iter {
        a += pair[0] * pair[0];
        b += pair[1] * pair[1];
    }
    let mut sum = a + b;
    if let [x] = iter.remainder() { sum += x * x }
    r6_tether_exit(h);
    (sum / n as f64).sqrt()
}
