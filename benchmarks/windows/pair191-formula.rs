#![no_std]
#[no_mangle]
pub extern "C" fn pairi32(n:i32,mut x:i32)->i64 {
    if n as u32 <= 1427 {
        // The guarded product is in 0..=2_034_902. No division fault.
        let delta=if x>=0 {n*(n-1)/2} else {-n};
        if let Some(end)=x.checked_add(delta) {return i64::from(end);}
    }
    if n as u32 > 10000 {return 2147483650;}
    for i in 0..n {
        if i>=1427 {return 2147483650;}
        let next=if x>=0 {x.checked_add(i)} else {x.checked_sub(1)};
        x=match next{Some(v)=>v,None=>return 2147483648};
    }
    i64::from(x)
}
