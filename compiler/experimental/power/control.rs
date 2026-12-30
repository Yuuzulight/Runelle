#[no_mangle]
pub extern "C" fn pairi32(a:i32,e:i32)->i64 {
    if e<0 {return 2147483650}
    if e==0 {return 1}
    match a {
        0|1 => return i64::from(a),
        -1 => return if e%2==0 {1} else {-1},
        _ => ()
    }
    if e>31 {return 2147483648}
    let mut v=1i32;
    for _ in 0..e {
        let Some(next)=v.checked_mul(a) else {return 2147483648};
        v=next;
    }
    i64::from(v)
}
