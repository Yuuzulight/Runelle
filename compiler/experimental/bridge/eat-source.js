'use strict';

const assert=require('node:assert/strict');
function replace(text,from,to) {
  assert.equal(text.split(from).length,2,from);
  return text.replace(from,to);
}
// All distinct put(2,...) literals in the pinned parser. Both compiler
// stages enforce the same closed domain. No new bootstrap service.
function allowed(x) {
  return [40,41,44,45,58,61,62,73,110,116,123,125].map(n=>'eq('+x+','+n+')')
    .reduce((a,b)=>'add('+a+','+b+')');
}
function profiles(sources) {
  const {bumpParse,bumpRoot}=require('./bump-source').profiles(sources);
  let p=replace(bumpParse.toString(),'put(4,8) emit() put(4,0) emit()\n while','put(4,9) emit() put(4,0) emit()\n while');
  p=replace(p,'if eq(ch(),49){put(4,15)}else{bad()}',
    'if eq(ch(),49){put(4,15)}else{if eq(ch(),50){put(4,19)}else{bad()}}');
  // Only a statement can set the expected byte. Cell 285 is compiler
  // scratch outside the staged prefix, block bookkeeping and name table.
  p=replace(p,`    node()
    if eq(ch(),48){put(4,17)}else{if eq(ch(),49){put(4,18)}else{bad()}}
    bump() skip() put(7,sub(d(),1)) emit() comma() expr()`,`    node()
    if eq(ch(),50){
     bump() skip() put(7,sub(d(),1)) put(4,20) emit() comma() node()
     if eq(ch(),48){bad()}else{}
     put(285,0)
     while digit(){
      if lt(get(285),100){}else{bad()}
      put(285,add(mul(get(285),10),sub(ch(),48))) bump()
     }
     if ${allowed('get(285)')}{}else{bad()}
     put(4,get(285)) emit() put(7,sub(d(),1)) skip()
    }else{
     if eq(ch(),48){put(4,17)}else{if eq(ch(),49){put(4,18)}else{bad()}}
     bump() skip() put(7,sub(d(),1)) emit() comma() expr()
    }`);
  let r=replace(bumpRoot.toString(),'if eq(byte(),8){}else{bad()}','if eq(byte(),9){}else{bad()}');
  // Clear R10D in the scalar entry alone. Nullary calls share this
  // invocation's register, including across comparisons and byte reads.
  r=replace(r,'if lt(get(26),get(25)){block()}else{}',
    'if lt(get(26),get(25)){block()}else{put(3,69) emit() put(3,49) emit() put(3,210) emit()}');
  r=replace(r,'if add(eq(v(),13),add(eq(v(),14),eq(v(),15)))',
    'if add(add(eq(v(),13),eq(v(),19)),add(eq(v(),14),eq(v(),15)))');
  r=replace(r,`    put(3,137) emit()
    if eq(v(),14){put(3,248)}else{put(3,240)}
    emit()`,`    if eq(v(),19){
     put(3,68) emit() put(3,137) emit() put(3,208) emit()
    }else{
     put(3,137) emit()
     if eq(v(),14){put(3,248)}else{put(3,240)}
     emit()
    }`);
  // Tag 20 is a whole put statement with two literal operands. Its
  // node and each operand consume a visit before the register changes.
  r=replace(r,`   if add(eq(v(),4),add(eq(v(),17),eq(v(),18))){}else{bad()}
   expr()`,`   if eq(v(),20){
    node()
    if lt(get(7),62){}else{bad()}
    put(7,add(get(7),2)) fuel() fuel()
    byte() if ${allowed('v()')}{}else{bad()}
    put(3,65) emit() put(3,186) emit() put(5,v()) word()
    put(3,49) emit() put(3,192) emit() put(6,sub(d(),1))
   }else{
    if add(eq(v(),4),add(eq(v(),17),eq(v(),18))){}else{bad()}
    expr()
   }`);
  return {eatParse:Buffer.from(p),eatRoot:Buffer.from(r)};
}
module.exports={profiles};
