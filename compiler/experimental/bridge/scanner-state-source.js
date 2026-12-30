'use strict';

const assert=require('node:assert/strict');
function replace(text,from,to) {
  assert.equal(text.split(from).length,2,from);
  return text.replace(from,to);
}
function profiles(sources) {
  const {cellParse,cellRoot}=require('./cells-source').profiles(sources);
  let p=replace(cellParse.toString(),'put(4,6) emit() put(4,0) emit()\n while','put(4,7) emit() put(4,0) emit()\n while');
  p=replace(p,'    if eq(key(),7348){',`    if eq(key(),594980){put(4,16) emit()}else{
     if eq(key(),17076){
      node()
      if eq(ch(),48){put(4,17)}else{if eq(ch(),49){put(4,18)}else{bad()}}
      bump() skip() put(7,sub(d(),1)) emit() comma() expr()
     }else{
    if eq(key(),7348){`);
  p=replace(p,'    }}\n    put(2,41) eat()', '    }}}}\n    put(2,41) eat()');

  let r=replace(cellRoot.toString(),'if eq(byte(),6){}else{bad()}','if eq(byte(),7){}else{bad()}');
  // Tag 16 consumes DL only when R8D (remaining bytes) is positive.
  // Empty input returns -1 or exits through done with the read-error code.
  // Tags 17/18 charge the literal index before the value. Save the slot
  // across descent, validate the result, then update EDI or ESI and zero EAX.
  // All words are little endian. scanner-state-check.js uses symbolic GNU as.
  r=replace(r,'  if add(eq(v(),13),',`  if eq(v(),16){
   put(5,1958774085) word() put(5,-1028255989) word()
   put(5,1091103425) word() put(5,350996735) word()
   put(5,-72) word() put(5,-914012673) word()
   put(5,79170164) word() put(5,-377487360) word()
   put(5,sub(58,add(get(2),73))) word()
  }else{
   if add(eq(v(),17),eq(v(),18)){
    if add(eq(d(),16),eq(get(7),63)){bad()}else{}
    put(7,add(get(7),1)) fuel()
    put(add(8,d()),v()) expr()
    if eq(target(),17){
     put(5,2097150083) word() put(5,16727309) word()
     put(5,108986368) word() put(5,-1070479479) word()
    }else{
     put(5,2080438403) word() put(5,536886541) word()
     put(5,108986368) word() put(5,-1070479735) word()
    }
    put(5,62393067) word() put(5,-377487360) word()
    put(5,sub(58,add(get(2),73))) word()
   }else{
  if add(eq(v(),13),`);
  r=replace(r,'  }\n }\n return put(6,sub(d(),1))','  }}}\n }\n return put(6,sub(d(),1))');
  return {stateParse:Buffer.from(p),stateRoot:Buffer.from(r)};
}
module.exports={profiles};
