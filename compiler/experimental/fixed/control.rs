#[no_mangle]
pub extern "C" fn pairi32(a:i32,b:i32)->i64 {
    let divide=cfg!(divide);
    let Some(p)=a.checked_mul(if divide {1000} else {b}) else {return 2147483648};
    let d=if divide {b} else {1000};
    if d==0 {return 2147483649}
    p.checked_div(d).map(i64::from).unwrap_or(2147483648)
}
