#[repr(C)]
pub struct Snapshot { len: u32, bytes: [u8; 256] }
#[repr(C)]
pub struct Result256 { value: i64, visits: u64 }

const fn step(c: u8) -> (usize,u64) {
    match c {
        b'0'..=b'9' => (1,29),
        b'A'..=b'Z' => (1,21),
        b'a'..=b'z' | b'_' => (1,23),
        0..=47 => (0,25),
        58..=64 => (0,27),
        _ => (0,21),
    }
}
#[cfg(table)]
const VALUES: [u8; 256] = {
    let mut entries = [0; 256];
    let mut i = 0;
    while i < 256 {
        let (inc, cost) = step(i as u8);
        entries[i] = (2 * cost + inc as u64) as u8;
        i += 1;
    }
    entries
};
#[no_mangle]
pub extern "C" fn read256(s: Snapshot) -> Result256 {
    let n = s.len as usize;
    if n > s.bytes.len() { return Result256 { value: 2147483651, visits: 0 }; }
    let mut cursor = 0;
    let mut visits = 7;
    for i in 0..n {
        if cursor != i { visits += 5; continue; }
        #[cfg(table)]
        let (inc, cost) = {
            let t = VALUES[s.bytes[i] as usize];
            ((t & 1) as usize, (t >> 1) as u64)
        };
        #[cfg(not(table))]
        let (inc, cost) = step(s.bytes[i]);
        cursor += inc;
        visits += cost;
    }
    Result256 { value: cursor as i64, visits }
}
