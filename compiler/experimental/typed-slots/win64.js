'use strict';

// Private backend hooks for the checked slot encoder. All fixup targets
// are local. Only the entry follows the public Windows calling convention.
function backend({wide,emit,word,byte,mark,branch,access,offset}) {
  const starts=[];
  // Home space, private outgoing arguments, immutable locals. All 16-aligned.
  const size=32+(wide?128:64)+128;
  function invoke(id) {
    branch('e8',id);
    emit('4585c9'); branch('0f85','done'); // r9d propagates first fault
  }
  function call(s) {
    for (const [i,slot] of s.args.entries()) {
      access('8b45',slot);
      const displacement=32+8*i;
      if(i>=(wide?16:8))throw Error('Outgoing argument area exceeded');
      if(displacement<=127){emit('894424'); byte(displacement);}
      else {emit('898424'); word(displacement);}
    }
    invoke(s.callee);
  }
  function repeat(s,labels) {
    const {loop,exit}=labels ?? {loop:Symbol(),exit:Symbol()};
    access('8b4d',s.count);
    emit('81f9'); word(10000); branch('0f87','badCount');
    access('8b45',s.seed);
    emit('89442420c7442428'); word(0); // accumulator, index
    mark(loop);
    access('8b4d',s.count);
    emit('394c2428'); branch('0f83',exit);
    invoke(s.callee);
    emit('89442420ff442428'); branch('e9',loop);
    mark(exit); emit('8b442420');
  }
  function frame(id,plan,entry,block) {
    starts.push(offset());
    mark(id);
    // Save rbp and allocate 32 home + 64 or 128 argument + 128 local bytes.
    // rsp stays fixed until the epilogue. rbp addresses only local data.
    emit('554881ec'); word(size); emit('488dac24'); word(size);
    if (entry) {
      emit('4189ca4189cb4531c9'); // initial r10d, remaining r11d, fault r9d
      emit('81f910270000'); branch('0f87','limit');
    }
    block(plan.body);
    branch('e9','done');
    mark('overflow'); emit('41b9'); word(1); branch('e9','fault');
    mark('division'); emit('41b9'); word(2); branch('e9','fault');
    mark('limit'); emit('4531db');
    mark('badCount'); emit('41b9'); word(3);
    mark('fault'); emit('31c0');
    mark('done');
    if (entry) {
      // Forms Win64 layout: zero-extended word | spent<<32 | fault<<48.
      emit('4529da49c1e2204c09d049c1e1304c09c8');
    }
    emit('4881c4'); word(size); emit('5dc3');
  }
  return {call,repeat,frame,coff:text=>object(text,starts,size)};
}

// AMD64 COFF. The linker resolves three image-relative RVAs per frame.
// Every function shares the same unwind recipe (ALLOC_LARGE, PUSH_NONVOL).
function object(text,starts,size) {
  const unwind=Buffer.from([1,16,3,0,8,1,size/8,0,1,0x50,0,0]);
  const code=140, pdata=code+text.length, xdata=pdata+12*starts.length;
  const rel=xdata+unwind.length, symbols=rel+30*starts.length;
  const out=Buffer.alloc(symbols+40);
  const u16=(p,n)=>out.writeUInt16LE(n,p),u32=(p,n)=>out.writeUInt32LE(n,p);
  u16(0,0x8664); u16(2,3); u32(8,symbols); u32(12,2);
  function section(p,name,start,end,flags) {
    out.write(name,p); u32(p+16,end-start); u32(p+20,start); u32(p+36,flags);
  }
  section(20,'.text',code,pdata,0x60500020);
  section(60,'.pdata',pdata,xdata,0x40300040);
  section(100,'.xdata',xdata,rel,0x40300040);
  u32(84,rel); u16(92,3*starts.length);
  out.set(text,code); out.set(unwind,xdata);
  for (const [i,start] of starts.entries()) {
    u32(pdata+12*i,start); u32(pdata+12*i+4,starts[i+1]??text.length);
    for (let k=0;k<3;k++) {
      const at=rel+30*i+10*k;
      u32(at,12*i+4*k); u32(at+4,k===2?1:0); u16(at+8,3);
    }
  }
  out.write('rnslots',symbols); u16(symbols+12,1); out[symbols+16]=2;
  out.write('rnunwind',symbols+18); u16(symbols+30,3); out[symbols+34]=3;
  u32(symbols+36,4);
  return out;
}
module.exports={backend};
