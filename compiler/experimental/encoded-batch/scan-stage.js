'use strict';
const assert=require('node:assert/strict');
const {join}=require('node:path');
const {validate}=require('../bytes-native-checks');
const {lower}=require('./ir');
const {compile,compileBatch}=require('./single');
const bounds=require('./single-bounds');

module.exports=function stage(tool,read,cap,batch) {
  const obj=(batch?compileBatch:compile)(lower(cap));
  tool('as',['--64',...(batch?['--defsym','BATCH=1']:[]),'--defsym','CAP='+cap,'-o','ref.o',join(__dirname,'single.s')]);
  assert.match(String(tool('readelf',['-r','ref.o'])),/There are no relocations/);
  tool('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
  const code=read('ref.bin');
  validate(obj,code);
  const listing=String(tool('objdump',['--no-show-raw-insn','-d','-M','intel','ref.o']));
  bounds(listing,batch);
  if (!cap) {
    if (batch) {
      assert.throws(()=>bounds(listing.replace('r12+r14*2','r12+r14*4'),true));
      assert.throws(()=>bounds(listing.replace('rsi+0x1c','rsi+0x20'),true));
      assert.throws(()=>bounds(listing.replace(/pop\s+r14/,'pop r13'),true));
    }
    assert.throws(()=>bounds(listing.replace('r9d,edx','r9d,ecx'),batch));
    assert.throws(()=>bounds(listing.replace('r11*1+0x14','r11*1+0x24'),batch));
  }
  for (const offset of [18,160,413,424,480,obj.length-1]) {
    const bad=Buffer.from(obj); bad[offset]^=1;
    assert.throws(()=>validate(bad,code),assert.AssertionError);
  }
  return {obj,code};
};
