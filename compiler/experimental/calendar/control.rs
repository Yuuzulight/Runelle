// Numeric adaptation of Argos Calendar::key. See README.md and Argos.NOTICE.
fn days(y:i32,m:i32)->i32 {
    match m {
        2 if y%4==0 && (y%100!=0 || y%400==0)=>29,
        2=>28, 4|6|9|11=>30, _=>31
    }
}
#[no_mangle]
pub extern "C" fn pairi32(v:i32,k:i32)->i64 {
    let delta=match k {37=>-1,38=>-7,39=>1,40=>7,_=>return -i64::from(v)};
    let (mut y,mut m,mut n)=(v/512,v/32%16,v%32+delta);
    if n<1 {
        if m==1 {m=12;y-=1} else {m-=1}
        n+=days(y,m);
    } else if n>days(y,m) {
        n-=days(y,m);
        if m==12 {m=1;y+=1} else {m+=1}
    }
    i64::from(y*512+m*32+n)
}
