fn neg(v:i32)->i32 { if v>0 {-v} else {v} }
fn value(a:i32,b:i32)->Option<i32>{
    let lcm=cfg!(lcm);
    if lcm && (a==0||b==0) {return Some(0)}
    let aa=a.checked_abs()?;
    let (mut x,mut y)=if lcm {(neg(a),neg(b))} else {(aa,b.checked_abs()?)};
    for _ in 0..if lcm {48} else {47} {
        if y!=0 {
            let r=if lcm && y== -1 {0} else {x%y};
            x=y; y=r;
        }
    }
    if !lcm { return Some(x) }
    (aa/x.checked_neg()?).checked_mul(b.checked_abs()?)
}
#[no_mangle]
pub extern "C" fn pairi32(a:i32,b:i32)->i64 {
    value(a,b).map(i64::from).unwrap_or(2147483648)
}
