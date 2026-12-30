#[no_mangle]
pub extern "C" fn pairi32(a:i32,scale:i32)->i64 {
    let powers=[1,10,100,1000,10000,100000,1000000,10000000,100000000,1000000000];
    if cfg!(divide) {
        let Some(&factor)=powers.get(scale as usize) else {return 2147483650};
        a.checked_mul(factor).map(|p| i64::from(p/1250)).unwrap_or(2147483648)
    } else {
        let Some(p)=a.checked_mul(2400) else {return 2147483648};
        let Some(&factor)=powers.get(scale as usize) else {return 2147483650};
        i64::from(p/factor)
    }
}
