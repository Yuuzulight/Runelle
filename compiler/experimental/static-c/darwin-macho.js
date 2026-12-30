'use strict';
const assert=require('node:assert/strict');
const {relocate}=require('./darwin-model');
const name='_runelle_demo_offset';
const cpu={x64:0x01000007,arm64:0x0100000c};

// Read only a thin 64-bit Mach-O. All callers additionally pin whole files.
function read(b,arch,linked) {
  const u=p=>b.readUInt32LE(p);
  const str=(p,end)=>b.toString('ascii',p,end).split('\0')[0];
  assert.equal(u(0),0xfeedfacf);
  assert.equal(u(4),cpu[arch]);
  assert.equal(u(12),linked?2:1);
  let at=32,text,table,entry,signature,executable=0;
  const libraries=[];
  for(let i=0;i<u(16);i++) {
    const cmd=u(at),size=u(at+4);
    assert(size>=8 && at+size<=b.length);
    if(cmd===0x19) {
      const permissions=u(at+60);
      if(linked && (permissions&4)) {
        executable++;
        assert.equal(permissions,5);
        assert.equal(str(at+8,at+24),'__TEXT');
      }
      assert.equal(size,72+80*u(at+64));
      for(let j=at+72;j<at+size;j+=80) {
        const section=str(j,j+16);
        if(section!=='__text') {
          assert.equal(u(j+60),0);
          assert(!(u(j+64)&0x80000400));
          continue;
        }
        assert(!text);
        assert.equal(str(j+16,j+32),'__TEXT');
        const offset=u(j+48),length=Number(b.readBigUInt64LE(j+40));
        assert(offset+length<=b.length);
        text={offset,code:b.subarray(offset,offset+length),rel:u(j+56),count:u(j+60),
          addr:Number(b.readBigUInt64LE(j+32))};
      }
    } else if(cmd===2) {
      assert(!table);
      table={start:u(at+8),count:u(at+12),strings:u(at+16),size:u(at+20)};
    } else if(cmd===0x80000028) entry=Number(b.readBigUInt64LE(at+8));
    else if(cmd===0x1d) signature=u(at+8);
    else if(cmd===0xc) libraries.push(str(at+u(at+8),at+size));
    else assert(![0x80000018,0x8000001f,0x80000023,0x20,0x8000001c].includes(cmd));
    at+=size;
  }
  assert.equal(at,32+u(20));
  assert(table && text && table.strings+table.size<=b.length);
  const symbols=[];
  for(let i=0;i<table.count;i++) {
    const p=table.start+16*i;
    assert(u(p)<table.size);
    symbols.push({name:str(table.strings+u(p),table.strings+table.size),
      type:b[p+4],section:b[p+5],value:Number(b.readBigUInt64LE(p+8))});
  }
  const imports=symbols.filter(s=>(s.type&15)===1);
  if(linked) {
    assert.equal(executable,1);
    assert.equal(entry,text.offset);
    assert.equal(text.count,0);
    assert.deepEqual(imports,[]);
  }
  return {text,symbols,imports,libraries,signature};
}

function object(b,arch,expected,sites=[]) {
  const {text,imports,symbols}=read(b,arch,false);
  assert(text.code.equals(expected),'Object text');
  assert.equal(text.count,sites.length);
  const exports=symbols.filter(s=>(s.type&15)===15);
  assert.deepEqual(exports.map(s=>s.name),[sites.length?'_main':name]);
  assert.equal(exports[0].value,text.addr);
  assert.deepEqual(imports.map(s=>s.name),sites.length?[name]:[]);
  for(let i=0;i<text.count;i++) {
    const at=text.rel+i*8,info=b.readUInt32LE(at+4);
    assert.equal(b.readUInt32LE(at),sites[sites.length-i-1]);
    assert.equal(info>>>24,0x2d); // BRANCH / BRANCH26, external, pcrel, four bytes
    assert.equal(symbols[info&0xffffff],imports[0]);
  }
  return text;
}

function linked(b,arch,model,body,apple) {
  const {text,symbols,libraries,signature}=read(b,arch,true);
  assert.deepEqual(libraries,apple?['/usr/lib/libSystem.B.dylib']:[]);
  if(apple) assert(signature && signature<b.length);
  const offset=symbols.find(s=>s.name===name).value-text.addr;
  assert.equal(symbols.find(s=>s.name==='_main').value,text.addr);
  const caller=relocate(arch,model,offset);
  assert(text.code.subarray(0,caller.length).equals(caller),'Relocated calls');
  assert(text.code.subarray(offset).equals(body),'Linked leaf');
  return text;
}
module.exports={read,object,linked};
