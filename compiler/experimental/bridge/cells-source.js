'use strict';

// Build the private v6 profile from #339 without changing either v5 image.
const assert=require('node:assert/strict');
function replace(text,from,to) {
  assert.equal(text.split(from).length,2,from);
  return text.replace(from,to);
}
function profiles(sources) {
  const {refusalParse,refusalRoot}=require('./refusal-source').profiles(sources);
  let p=replace(refusalParse.toString(),'put(4,5) emit() put(4,0) emit()\n while','put(4,6) emit() put(4,0) emit()\n while');
  // The original identifier scanner packs "get" as 7348. Consume exactly
  // one literal digit before the shared ')' check. Charge both nodes.
  p=replace(p,'    if eq(key(),1130068){',`    if eq(key(),7348){
     node()
     if eq(ch(),48){put(4,14)}else{if eq(ch(),49){put(4,15)}else{bad()}}
     bump() skip() put(7,sub(d(),1)) emit()
    }else{ if eq(key(),1130068){`);
  p=replace(p,'    }\n    put(2,41) eat()', '    }}\n    put(2,41) eat()');
  let r=replace(refusalRoot.toString(),'if eq(byte(),5){}else{bad()}','if eq(byte(),6){}else{bad()}');
  // Tags 14/15 have no address operand. Use the private SysV by-value
  // inputs in EDI/ESI, which the entire nullary profile leaves untouched.
  r=replace(r,'  if eq(v(),13){','  if add(eq(v(),13),add(eq(v(),14),eq(v(),15))){');
  r=replace(r,'   put(3,184) emit() put(5,-2147483645) word()',`   if eq(v(),13){
    put(3,184) emit() put(5,-2147483645) word()`);
  r=replace(r,'put(5,sub(58,add(get(2),73))) word()',`put(5,sub(58,add(get(2),73))) word()
   }else{
    put(3,137) emit()
    if eq(v(),14){put(3,248)}else{put(3,240)}
    emit()
   }`);
  // Only the v6 declaration tables move. The arity arrays are zeroed
  // by the bootstrap runtime. The final scalar frame has no arity entry.
  p=replace(p,'lt(15,n())','lt(40,n())');
  p=replace(p,'get(add(300,get(16)))','get(add(492,get(16)))');
  p=replace(p,'put(add(300,n()),key())','put(add(492,n()),key())');
  p=replace(p,'get(add(320,get(14)))','get(add(533,get(14)))');
  r=replace(r,'lt(get(25),17)','lt(get(25),42)');
  r=replace(r,'get(add(2120,target()))','get(add(2206,target()))');
  r=replace(r,'{param()}else{','{bad()}else{');
  r=r.replaceAll('add(2100,','add(2164,');
  return {cellParse:Buffer.from(p),cellRoot:Buffer.from(r)};
}
module.exports={profiles};
