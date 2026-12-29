#![no_std]
#[no_mangle]
pub extern "C" fn pairi32(n:i32,mut x:i32)->i64 {
    if n as u32 > 10000 { return 2147483650; }
    if n <= 3331 {
        // Both operands fit signed i32 and n is in 0..=3331.
        let wide=i64::from(n);
        if let Some(delta)=wide.checked_mul(wide-1) {
            if let Some(sum)=x.checked_add((delta/2) as i32){return i64::from(sum);}
        }
    }
    for i in 0..n {
        if i>=3331 {return 2147483650;}
        x=match x.checked_add(i){Some(v)=>v,None=>return 2147483648};
    }
    i64::from(x)
}
