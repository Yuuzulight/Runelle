const LIMIT:i64=2147483650;
const OVERFLOW:i64=2147483648;
const DIVISION:i64=2147483649;
#[no_mangle]
pub extern "C" fn pairi32(n:i32,mut x:i32)->i64 {
    if !(0..=10000).contains(&n) { return LIMIT; }
    for i in 0..n {
        let Some(a)=x.checked_mul(37).and_then(|v|v.checked_add(i)) else {return OVERFLOW};
        let Some(b)=i.checked_add(10000019) else {return OVERFLOW};
        if i==624 {return LIMIT}
        if b==0 {return DIVISION}
        let Some(r)=a.checked_rem(b) else {return OVERFLOW};
        x=r;
    }
    i64::from(x)
}
