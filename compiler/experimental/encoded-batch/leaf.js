'use strict';
// Closed SysV x64 convention probe. No source, external text or addresses.
function emit() {
  const bytes=[],targets=new Map(),fixups=[];
  const op=(...xs)=>bytes.push(...xs);
  const label=name=>targets.set(name,bytes.length);
  function branch(target,condition) {
    if (target==='refuse') {
      op(15,condition+16);
      fixups.push([bytes.length,target,4]);
      op(0,0,0,0);
    } else {
      op(condition);
      fixups.push([bytes.length,target,1]);
      op(0);
    }
  }
  op(0x66,15,0xef,0xc0,0xf3,15,0x7f,6);
  for (let offset=16;offset<128;offset+=16) op(0xf3,15,0x7f,0x46,offset);
  op(0x81,0xfa,0,1,0,0); branch('refuse',0x77);
  op(0x83,0xf9,24); branch('refuse',0x77);
  op(0x81,0x3f,69,66,48,49); branch('refuse',0x75);
  op(0x83,0x7f,4,1); branch('refuse',0x75);
  op(0x66,0x83,0x7f,8,4); branch('refuse',0x75);
  op(0x45,0x31,0xc0,0x45,0x31,0xc9);
  label('next');
  op(0x41,0x39,0xd1); branch('fault',0x73);
  op(0x42,15,0xb7,0x44,0x4f,16,0x41,0xff,0xc1);
  op(0x83,0xf8,33); branch('invalid',0x74);
  op(0x83,0xe8,65,0x83,0xf8,25);
  op(0x77); fixups.push([bytes.length,'refuse',1]); op(0);
  op(0x41,0xc1,0xe0,6,0x41,9,0xc0);
  op(0x41,0x83,0xf9,4); branch('next',0x72);
  op(0x66,0xc7,0x46,16,3,3);
  for (let i=0;i<3;i++) {
    if (!i) op(0x85,0xc9);
    else op(0x83,0xf9,i);
    branch('complete',0x74);
    if (i<2) op(0x44,0x89,0xc0,0xc1,0xe8,8*(2-i),0x88,0x46,20+i);
    else op(0x44,0x88,0x46,22);
    op(0xc6,0x46,18,i+1);
  }
  branch('complete',0xeb);
  label('invalid'); op(0xc6,0x46,16,2);
  label('complete'); op(0x66,0xc7,0x46,4,1,1);
  branch('done',0xeb);
  label('fault'); op(0xc6,0x46,4,2,0x44,0x88,0x4e,13);
  label('done'); op(0xc7,6,69,82,48,49,0x88,0x4e,6,0x66,0x89,0x56,8,
    0x66,0x44,0x89,0x4e,10,0x31,0xc0,0xc3);
  label('refuse'); op(0xb8,1,0,0,0,0xc3);
  const code=Buffer.from(bytes);
  for (const [at,name,n] of fixups) {
    if (!targets.has(name)) throw Error('Missing target');
    code.writeIntLE(targets.get(name)-at-n,at,n);
  }
  return code;
}

// Reuse the closed hidden ET_REL envelope, changing only the two
// text sizes and replacing the entire original function body.
module.exports=function leaf() {
  const code=emit();
  const header=Buffer.from(require('../bytes-native-v1').compile('length').object.subarray(0,480));
  header.writeBigUInt64LE(BigInt(code.length),160);
  header.writeBigUInt64LE(BigInt(code.length),424);
  return Buffer.concat([header,code]);
};
