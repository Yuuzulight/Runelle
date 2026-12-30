const TABLE: [u8; 256] = {
    let mut values = [0; 256];
    let mut c = 0;
    while c < 256 {
        values[c] = match c {
            65..=90 => 43,
            97..=122 => 47,
            0..=96 => 38,
            _ => 42,
        };
        c += 1;
    }
    values
};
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
        let t = TABLE[s.bytes[i] as usize];
        cursor += (t & 1) as usize;
        visits += (t >> 1) as u64;
    }
    Result256 { value: cursor as i64, visits }
}
