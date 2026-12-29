'use strict';
// Shared synthetic data only. No original application code.
module.exports=function corpus(compare) {
  compare();
  compare(null,'','AA==','AAA=');
  compare('A','AA','AAA','AAAA');
  compare('AB==','AAB=','AA=A','===A');
  compare('A'.repeat(128),'B'.repeat(128));
  compare('AA\ud800A','\u0100AAA','-AAA','A_AA');
  const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (const c of alphabet) compare('A'+c+'==','AA'+c+'=','AA='+c,c+'AAA');
  for (let n=0;n<256;n++) {
    const c=String.fromCharCode(n);
    for (const pattern of ['QUJD','Zg==','Zm8=','QUJDZg==']) {
      for (let start=0;start<pattern.length;start+=4)
        compare(...Array.from({length:4},(_,j)=>pattern.slice(0,start+j)+c+pattern.slice(start+j+1)));
    }
  }
  const header=Buffer.from('89504e470d0a1a0a0000000d494844520000000100000001','hex');
  for (let n=0;n<=96;n++) {
    const b=Buffer.alloc(n,255);
    header.copy(b);
    const s=b.toString('base64');
    compare(s,s.slice(0,-1)+'!');
  }
  for (let i=0;i<24;i++) {
    const b=Buffer.from(header);
    b[i]^=128;
    compare(b.toString('base64'),header.toString('base64'),'AA==','');
  }
};
