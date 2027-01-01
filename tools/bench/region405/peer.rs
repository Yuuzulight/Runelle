extern "C" {
    fn _exit(code: i32) -> !;
    #[cfg(region)]
    fn r6_region_enter() -> u64;
    #[cfg(region)]
    fn r6_region_alloc_u64(bytes: u64) -> usize;
    #[cfg(region)]
    fn r6_region_exit(mark: u64) -> i64;
}

fn add(a: i64, b: i64) -> i64 {
    a.checked_add(b).unwrap_or_else(|| unsafe { _exit(3) })
}

#[no_mangle]
pub extern "C" fn peer_total(n: i64) -> i64 {
    let mut total = 0;
    for k in 0..n {
        #[cfg(region)]
        let mark = unsafe { r6_region_enter() };
        // The runtime provides 256 exclusive bytes aligned to 8 until region exit.
        // No initially uninitialized storage is read.
        #[cfg(region)]
        let buf = unsafe {
            &mut *(r6_region_alloc_u64(256) as *mut [std::mem::MaybeUninit<i64>; 32])
        };
        #[cfg(not(region))]
        let buf = &mut [std::mem::MaybeUninit::<i64>::uninit(); 32];

        let base = (k & 1023) as u64;
        for (i, slot) in buf.iter_mut().enumerate() {
            let i = i as u64;
            slot.write(((base + i * 7) ^ (i * 13)) as i64);
        }
        let mut acc = 0;
        for slot in buf.iter() {
            // Every slot has been initialized exactly once above.
            acc = add(acc, unsafe { slot.assume_init() });
        }
        #[cfg(region)]
        unsafe { r6_region_exit(mark); }
        total = add(total, acc);
    }
    total
}
