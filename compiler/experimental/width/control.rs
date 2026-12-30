#[no_mangle]
pub extern "C" fn pairi32(mut x:i32,i:i32)->i64 {
    let mut width=i32::from(x<=0);
    if x!=0 {
        let mut rest=x;
        for _ in 0..10 {
            if rest!=0 {rest/=10; width+=1;}
        }
    }
    if i<0 || i>=width {return -1}
    if i==0 && x<0 {return 45}
    for _ in 0..width-1-i {x/=10}
    i64::from(48+(x%10).abs())
}
