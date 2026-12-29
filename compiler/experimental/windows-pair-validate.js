'use strict';
const assert=require('node:assert/strict');
// Independent bounded COFF parser for generated leaf objects and trusted
// ML64 reference objects. Do not decode or run arbitrary external code.
function validateObject(bytes){
  const codeSize=bytes.readUInt32LE(36),sym=bytes.readUInt32LE(8);
  assert.ok(codeSize>=1&&codeSize<=256&&bytes.length===82+codeSize);
  assert.equal(bytes.readUInt16LE(0),0x8664);assert.equal(bytes.readUInt16LE(2),1);
  assert.equal(bytes.readUInt32LE(4),0);assert.equal(sym,60+codeSize);
  assert.equal(bytes.readUInt32LE(12),1);assert.equal(bytes.readUInt32LE(16),0);
  assert.equal(bytes.subarray(20,28).toString('hex'),'2e74657874000000');
  assert.equal(bytes.readUInt32LE(28),0);assert.equal(bytes.readUInt32LE(32),0);
  assert.equal(bytes.readUInt32LE(40),60);
  assert.equal(bytes.readUInt32LE(44),0);assert.equal(bytes.readUInt32LE(48),0);
  assert.equal(bytes.readUInt32LE(52),0);assert.equal(bytes.readUInt32LE(56),0x60500020);
  assert.equal(bytes.subarray(sym,sym+8).toString('hex'),'7061697269333200');
  assert.equal(bytes.readUInt32LE(sym+8),0);assert.equal(bytes.readUInt16LE(sym+12),1);
  assert.equal(bytes.readUInt16LE(sym+14),0x20);assert.equal(bytes[sym+16],2);
  assert.equal(bytes[sym+17],0);assert.equal(bytes.readUInt32LE(sym+18),4);
  return bytes.subarray(60,60+codeSize);
}
function referenceText(obj){
  assert.ok(obj.length>=64&&obj.length<=65536);
  assert.equal(obj.readUInt16LE(0),0x8664);assert.equal(obj.readUInt16LE(16),0);
  const count=obj.readUInt16LE(2),symAt=obj.readUInt32LE(8),symN=obj.readUInt32LE(12);
  assert.ok(count>=1&&count<=16&&symN>=1&&symN<=256&&20+40*count<=symAt);
  const strings=symAt+18*symN;assert.ok(strings+4<=obj.length);
  const stringSize=obj.readUInt32LE(strings);assert.ok(stringSize>=4&&strings+stringSize<=obj.length);
  const cstr=(at,limit)=>{assert.ok(at>=0&&at<limit&&limit<=obj.length);const z=obj.indexOf(0,at);assert.ok(z>=at&&z<limit);return obj.toString('ascii',at,z);};
  const symbols=new Map();
  for(let i=0;i<symN;){
    const at=symAt+18*i,zero=obj.readUInt32LE(at);
    const name=zero===0?cstr(strings+obj.readUInt32LE(at+4),strings+stringSize):obj.subarray(at,at+8).toString('ascii').replace(/\0.*$/,'');
    if(name==='pairref'||name==='pairref_end'){
      assert.ok(!symbols.has(name));symbols.set(name,{off:obj.readUInt32LE(at+8),section:obj.readUInt16LE(at+12)});
    }
    const aux=obj[at+17];assert.ok(i+1+aux<=symN);i+=1+aux;
  }
  const start=symbols.get('pairref'),end=symbols.get('pairref_end');
  assert.ok(start&&end&&start.section===end.section&&start.section>=1&&start.section<=count);
  const at=20+40*(start.section-1);
  // ML64 uses the exact .text$mn subsection before LINK combines it\n  // into the executable .text section. No other subsection is accepted.\n  assert.ok(['2e74657874000000','2e74657874246d6e'].includes(obj.subarray(at,at+8).toString('hex')),'reference code section');\n  const flags=obj.readUInt32LE(at+36);assert.ok((flags&0x20000000)!==0&&(flags&0x80000000)===0&&(flags&0x20)!==0,'reference RX code');
  const n=obj.readUInt32LE(at+16),off=obj.readUInt32LE(at+20);
  assert.equal(obj.readUInt16LE(at+32),0,'reference has relocation');
  assert.ok(off>=20+40*count&&off+n<=obj.length);
  assert.ok(start.off<end.off&&end.off<=n&&end.off-start.off<=256);
  return obj.subarray(off+start.off,off+end.off);
}
// Normalize only the exact register/immediate/short-branch forms used by
// the trusted leaf and the independent assembler. The alternate encodings
// are equivalent forms ML64 may choose. No memory operand except LEA
// (register arithmetic), no call, stack operation or unrecognized opcode.
function decode(code){
  assert.ok(code.length>=1&&code.length<=256);
  const simple=new Map([
    ['8bc1','mov eax,ecx'],['89c8','mov eax,ecx'],['8bc2','mov eax,edx'],['89d0','mov eax,edx'],
    ['448bc1','mov r8d,ecx'],['4189c8','mov r8d,ecx'],['448bc2','mov r8d,edx'],['4189d0','mov r8d,edx'],
    ['448bc9','mov r9d,ecx'],['4189c9','mov r9d,ecx'],['448bca','mov r9d,edx'],['4189d1','mov r9d,edx'],
    ['418bc1','mov eax,r9d'],['4489c8','mov eax,r9d'],['4103c0','add eax,r8d'],['4401c0','add eax,r8d'],
    ['412bc0','sub eax,r8d'],['4429c0','sub eax,r8d'],['410fafc0','imul eax,r8d'],
    ['418d40ff','lea eax,[r8-1]'],['d1e8','shr eax,1'],['4103c1','add eax,r9d'],['4401c8','add eax,r9d'],
    ['33c9','xor ecx,ecx'],['31c9','xor ecx,ecx'],['03c1','add eax,ecx'],['01c8','add eax,ecx'],
    ['ffc1','inc ecx'],['413bc8','cmp ecx,r8d'],['4439c1','cmp ecx,r8d'],['413bc0','cmp eax,r8d'],['4439c0','cmp eax,r8d'],
    ['4585c0','test r8d,r8d'],['9941f7f8','cdq;idiv r8d'],['85c0','test eax,eax'],
    ['0f48c2','cmovs eax,edx'],['d1f8','sar eax,1'],['4898','cdqe'],['c3','ret'],
    ['4533d2','xor r10d,r10d'],['4531d2','xor r10d,r10d'],
    ['453bd0','cmp r10d,r8d'],['4539c2','cmp r10d,r8d'],
    ['418bc2','mov eax,r10d'],['4489d0','mov eax,r10d'],
    ['418bc9','mov ecx,r9d'],['4489c9','mov ecx,r9d'],
    ['418bca','mov ecx,r10d'],['4489d1','mov ecx,r10d'],
    ['3bc1','cmp eax,ecx'],['39c8','cmp eax,ecx'],
    ['2bc1','sub eax,ecx'],['29c8','sub eax,ecx'],['0fafc1','imul eax,ecx'],
    ['448bc8','mov r9d,eax'],['4189c1','mov r9d,eax'],['4403c9','add r9d,ecx'],['4101c9','add r9d,ecx'],
    ['41ffc2','inc r10d'],['4963c1','movsxd rax,r9d']
  ]);
  const branches=new Map([[0x77,'ja'],[0x70,'jo'],[0x74,'je'],[0x75,'jne'],[0x72,'jb'],[0x7d,'jge'],[0xeb,'jmp']]);
  const records=[];let p=0;
  const has=(h)=>code.subarray(p,p+h.length/2).toString('hex')===h;
  while(p<code.length){
    const at=p;let name=null,target=null,n=0;
    if(branches.has(code[p])){
      n=2;assert.ok(p+n<=code.length);name=branches.get(code[p]);target=p+n+code.readInt8(p+1);
    }else if(has('4181f8')){n=7;assert.ok(p+n<=code.length);name='cmp r8d,'+code.readInt32LE(p+3);}
    else if(has('4183f8')){n=4;assert.ok(p+n<=code.length);name='cmp r8d,'+code.readInt8(p+3);}
    else if(has('4181fa')){n=7;assert.ok(p+n<=code.length);name='cmp r10d,'+code.readInt32LE(p+3);}
    else if(has('81f9')){n=6;assert.ok(p+n<=code.length);name='cmp ecx,'+code.readInt32LE(p+2);}
    else if(has('3d')){n=5;assert.ok(p+n<=code.length);name='cmp eax,'+code.readInt32LE(p+1);}
    else if(has('81f8')){n=6;assert.ok(p+n<=code.length);name='cmp eax,'+code.readInt32LE(p+2);}
    else if(has('41b8')){n=6;assert.ok(p+n<=code.length);name='mov r8d,'+code.readUInt32LE(p+2);}
    else if(has('b9')){n=5;assert.ok(p+n<=code.length);name='mov ecx,'+code.readUInt32LE(p+1);}
    else if(has('b8')){n=5;assert.ok(p+n<=code.length);name='mov eax,'+code.readUInt32LE(p+1);}
    else if(has('8d50')){n=3;assert.ok(p+n<=code.length);name='lea edx,[rax+'+code.readInt8(p+2)+']';}
    else if(has('8d90')){n=6;assert.ok(p+n<=code.length);name='lea edx,[rax+'+code.readInt32LE(p+2)+']';}
    else if(has('c1f8')){n=3;assert.ok(p+n<=code.length&&code[p+2]>=1&&code[p+2]<=30);name='sar eax,'+code[p+2];}
    else for(const [hex,op]of simple)if(has(hex)){name=op;n=hex.length/2;break;}
    assert.ok(name&&n>0&&p+n<=code.length,'unrecognized leaf instruction at '+p);
    records.push({at,name,target});p+=n;
  }
  assert.equal(p,code.length);assert.equal(records.at(-1).name,'ret','terminal leaf instruction');
  const indices=new Map(records.map((r,i)=>[r.at,i]));
  return records.map(r=>{
    if(r.target===null)return r.name;
    assert.ok(indices.has(r.target),'non-boundary leaf branch target');
    return r.name+' '+indices.get(r.target);
  });
}
function verifyLinked(pe,map,name,code){
  const match=[...map.matchAll(new RegExp('^\\s*[0-9a-fA-F]{4}:[0-9a-fA-F]{8}\\s+'+name+'\\s+([0-9a-fA-F]+)\\s+.*$','gm'))];
  assert.equal(match.length,1,'exact linked symbol '+name);
  assert.equal(pe.subarray(0,2).toString(),'MZ');const coff=pe.readUInt32LE(0x3c)+4;
  assert.equal(pe.subarray(coff-4,coff).toString('hex'),'50450000');
  assert.equal(pe.readUInt16LE(coff),0x8664);const opt=coff+20,optSize=pe.readUInt16LE(coff+16);
  assert.equal(pe.readUInt16LE(opt),0x20b);
  const rva=Number(BigInt('0x'+match[0][1])-pe.readBigUInt64LE(opt+24));
  assert.ok(Number.isSafeInteger(rva)&&rva>=0);
  let found=0;
  for(let i=0;i<pe.readUInt16LE(coff+2);i++){
    const s=opt+optSize+40*i,va=pe.readUInt32LE(s+12),n=pe.readUInt32LE(s+16),off=pe.readUInt32LE(s+20);
    if(rva>=va&&rva+code.length<=va+n){
      assert.equal(pe.subarray(s,s+8).toString('hex'),'2e74657874000000');
      const flags=pe.readUInt32LE(s+36);assert.ok((flags&0x20000000)!==0&&(flags&0x80000000)===0);
      const at=off+(rva-va);assert.ok(at+code.length<=pe.length);
      assert.deepEqual(pe.subarray(at,at+code.length),code,'linked leaf bytes '+name);found++;
    }
  }
  assert.equal(found,1,'exact linked RX section '+name);
}
module.exports={validateObject,referenceText,decode,verifyLinked};
