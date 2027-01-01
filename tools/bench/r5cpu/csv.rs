extern "C" {
    fn r6_tether_ptr(h: u64) -> usize;
    fn r6_len(h: u64) -> u64;
    fn r6_tether_exit(h: u64) -> i64;
    fn _exit(code: i32) -> !;
}

// The driver supplies a live, immutable vheap buffer of at most 64 KiB.
// The runtime provides a non-null pointer even when the length is zero.
#[no_mangle]
pub unsafe extern "C" fn csv_count_rows(h: u64) -> i64 {
    let ptr = r6_tether_ptr(h) as *const u8;
    let p = std::slice::from_raw_parts(ptr, r6_len(h) as usize);
    let mut rows = 0i64;
    let mut pos = 0;
    while pos < p.len() {
        rows = rows.checked_add(1).unwrap_or_else(|| _exit(3));
        let (mut quoted, mut start) = (false, true);
        while pos < p.len() {
            let b = p[pos];
            pos += 1;
            if quoted {
                if b == b'"' {
                    if p.get(pos) == Some(&b'"') {
                        pos += 1;
                    } else {
                        quoted = false;
                    }
                }
            } else if b == b'"' && start {
                quoted = true;
                start = false;
            } else if b == b'\r' || b == b'\n' {
                if b == b'\r' && p.get(pos) == Some(&b'\n') {
                    pos += 1;
                }
                break;
            } else {
                start = b == b',';
            }
        }
    }
    r6_tether_exit(h);
    rows
}
