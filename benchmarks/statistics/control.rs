#![no_std]
#[repr(C)]
pub struct Frame { version:u32, n:u32, data:[u8;256] }
#[repr(C)]
pub struct Text { word:u64, spent:u64, data:[u8;64] }

// Fixed caller provides separate live, aligned slots for 17 pairs and Text1.
// The frame bound implies at most 256 digits, sum 2304 and 9210 visits.
#[no_mangle]
pub extern "win64" fn rscan(fuel:u64,f:&Frame,history:&mut [u64;17])->u64 {
    let n=f.n as usize;
    if f.version!=1 || n>256 {return u32::MAX as u64}
    for i in n..256 {if f.data[i]!=0 {return u32::MAX as u64}}
    let (mut spent,mut count,mut sum)=(22u32,0u32,0u32);
    for (i,pair) in history.iter_mut().enumerate() {
        let start=i*16;
        if start>n {break}
        let len=(n-start).min(16);
        spent+=if len==16 {426} else {24+25*len as u32};
        for j in 0..len {
            // start + j < n <= 256
            let x=unsafe{*f.data.get_unchecked(start+j)} as u32;
            if x>=48 {
                spent+=2;
                if x<=57 {spent+=7; count+=1; sum+=x-48;}
            }
        }
        if spent>fuel as u32 {return ((0x30000+(fuel as u32)) as u64)<<32}
        *pair=((sum as u64)<<32)|count as u64;
    }
    ((spent as u64)<<32)|count as u64
}

#[no_mangle]
pub extern "win64" fn rformat(fuel:u64,args:&[u32;4],out:&mut Text,pattern:&[u8;65])->u64 {
    let fuel=fuel as u32;
    let mut tag=args[3]>>16;
    let mut spent=args[3]&65535;
    let mut len=0usize;
    if tag==0 {
        spent+=10;
        if spent>fuel {spent=fuel;tag=3;}
    }
    if tag==0 {
        for &token in pattern {
            if token==255 {break}
            if token<252 {
                if len>=64 {return u32::MAX as u64}
                out.data[len]=token;
                len+=1;
            } else {
                let mut x=args[(token-252) as usize];
                if x>i32::MAX as u32 {
                    if len>=64 {return u32::MAX as u64}
                    out.data[len]=45;
                    len+=1;
                    x=x.wrapping_neg();
                }
                let mut digits=[0u8;10];
                let mut k=0;
                loop {
                    // At most ten digits for any u32.
                    unsafe{*digits.get_unchecked_mut(k)=48+(x%10) as u8;}
                    x/=10;k+=1;
                    if x==0 {break}
                }
                while k>0 {
                    if len>=64 {return u32::MAX as u64}
                    k-=1;
                    out.data[len]=unsafe{*digits.get_unchecked(k)};
                    len+=1;
                }
            }
        }
        if spent+len as u32>fuel {tag=3;} else {spent+=len as u32;}
    }
    if tag!=0 {len=0;}
    for i in len..64 {out.data[i]=0;}
    out.word=if tag!=0 {(0x7fffffff+tag) as u64} else {len as u64};
    out.spent=spent as u64;
    out.word
}
