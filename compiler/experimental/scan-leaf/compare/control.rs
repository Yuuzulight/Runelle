#[repr(C)]
pub struct Snapshot { len: u32, bytes: [u8; 256] }
#[repr(C)]
pub struct Result256 { value: i64, visits: u64 }

#[no_mangle]
pub extern "C" fn read256(input: Snapshot) -> Result256 {
    let n = input.len as usize;
    if n > input.bytes.len() {
        return Result256 { value: 2147483651, visits: 0 };
    }
    let mut span = 0usize;
    let mut visits = 8u64;
    for i in 0..n {
        if i != span {
            visits += 6;
        } else {
            match input.bytes[i] {
                b'0'..=b'9' => { span += 1; visits += 24; }
                0..=47 => visits += 16,
                _ => visits += 18,
            }
        }
    }
    let (value, finish) = match (n, span) {
        (0, _) => (0, 7),
        (_, 0) => (-1, 18),
        _ => (span as i64, 14),
    };
    Result256 { value, visits: visits + finish }
}
