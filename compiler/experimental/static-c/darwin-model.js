'use strict';
// Independent instruction encoder. No assembler, linker or execution.
const assert=require('node:assert/strict');
const {limits}=require('./offset');

function model(arch,data,negative) {
  assert(['x64','arm64'].includes(arch));
  const arm=arch==='arm64',code=[],sites=[];
  const emit=hex=>code.push(...Buffer.from(hex,'hex'));
  const word=n=>code.push(n&255,n>>>8&255,n>>>16&255,n>>>24);
  function immediate(reg,low,high) {
    // MOVZ followed by three MOVK instructions, low halfword first.
    const parts=[low&65535,low>>>16,high&65535,high>>>16];
    parts.forEach((v,i)=>word((i?0xf2800000:0xd2800000)+i*0x200000+32*v+reg));
  }
  if(arm) {
    word(0xa9bf7bfd); word(0x910003fd);
  } else emit('554889e5');
  assert.equal(data.expected.length,112);
  data.expected.forEach(({result,spent,calls},i)=>{
    const [base,count,stride]=data.args[i>>3];
    const fuel=limits[i%8];
    const status=negative && i===85?0:result.fault?{Overflow:1,Limit:3}[result.fault]:0;
    const value=result.value??0;
    if(arm) {
      word(0x52800002+32*fuel); word(0x7100145f); word(0x540001a3); // b.lo +13
      immediate(0,base,count); immediate(1,stride,0);
      sites.push(code.length); word(0x94000000);
      word(0x528000a2); word(0x52800023); word(0x14000003);
      word(0xd2800060); word(0x52800003);
      immediate(4,status,value);
      word(0xeb04001f); word(0x540000a1);
      word(0x7100005f+1024*spent); word(0x54000061);
      word(0x7100007f+1024*calls); word(0x54000080);
      word(0x52800000+32*(i+1)); word(0xa8c17bfd); word(0xd65f03c0);
    } else {
      emit('ba'); word(fuel); emit('83fa05722048bf'); word(base); word(count);
      emit('be'); word(stride); emit('e8'); sites.push(code.length); word(0);
      emit('ba05000000b901000000eb07b80300000031c949b8');
      word(status); word(value); emit('4c39c0750a83fa'); code.push(spent);
      emit('750583f9'); code.push(calls); emit('7407b8'); word(i+1); emit('5dc3');
    }
  });
  if(arm) {
    word(0x52800000); word(0xa8c17bfd); word(0xd65f03c0);
  } else emit('31c05dc3');
  return {code:Buffer.from(code),sites};
}

function relocate(arch,{code,sites},leaf) {
  const out=Buffer.from(code);
  assert(leaf>=code.length && leaf<code.length+16);
  for(const pos of sites) {
    if(arch==='arm64') {
      assert.equal((leaf-pos)%4,0);
      out.writeUInt32LE(0x94000000+(leaf-pos)/4,pos);
    } else out.writeInt32LE(leaf-pos-4,pos);
  }
  return out;
}
module.exports={model,relocate};
