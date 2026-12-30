#[repr(C)]
pub struct Snapshot { len: u32, bytes: [u8; 256] }
#[repr(C)]
pub struct Result256 { value: i64, visits: u64 }

#[no_mangle]
pub extern "C" fn read256(s: Snapshot) -> Result256 {
    let n = s.len as usize;
    if n > s.bytes.len() { return Result256 { value: 2147483651, visits: 0 }; }
    let mut cursor = 0;
    let mut visits = 9;
    for i in 0..n {
        if cursor != i { visits += 5; continue; }
        match s.bytes[i] {
            b'0'..=b'9' => { cursor += 1; visits += 19; }
            0..=47 => visits += 15,
            _ => visits += 17,
        }
    }
    for i in 0..n {
        if cursor != i { visits += 5; continue; }
        match s.bytes[i] {
            b'A'..=b'Z' => { cursor += 1; visits += 21; }
            b'a'..=b'z' => { cursor += 1; visits += 23; }
            0..=96 => visits += 19,
            _ => visits += 21,
        }
    }
    Result256 { value: cursor as i64, visits }
}
