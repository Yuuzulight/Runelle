'use strict';

// Private v8. A declaration carries a counted statement block before its
// final expression. The scalar entry is still a single expression.
const assert=require('node:assert/strict');
function replace(s,a,b) {
  assert.equal(s.split(a).length,2,a);
  return s.replace(a,b);
}
function profiles(sources) {
  const {stateParse,stateRoot}=require('./scanner-state-source').profiles(sources);
  let p=replace(stateParse.toString(),'put(4,7) emit() put(4,0) emit()\n while','put(4,8) emit() put(4,0) emit()\n while');
  // Replace the unused scope helper. 280 is guard depth, 281..283
  // save the count byte's location for each block. 32..279 hold prefix.
  p=replace(p,p.slice(p.indexOf('art scope()'),p.indexOf('art decl()')),`art block()->Int{
 put(add(281,get(280)),add(32,get(3))) put(4,0) emit()
 if eq(ch(),125){put(11,0)}else{scan()}
 while mul(lt(0,key()),eq(eq(key(),609900110),0)){
  put(284,get(add(281,get(280))))
  if lt(get(get(284)),2){}else{bad()}
  put(get(284),add(get(get(284)),1))
  node()
  if eq(key(),294){
   if lt(get(280),2){}else{bad()}
   name() put(4,7) test() expr() comma() expr() end()
   put(7,sub(d(),1)) put(280,add(get(280),1))
   put(2,123) next() block() put(2,125) next()
   alt()
   put(2,123) next() block() put(2,125) next()
   put(280,sub(get(280),1))
  }else{
   open()
   if eq(key(),17076){
    node()
    if eq(ch(),48){put(4,17)}else{if eq(ch(),49){put(4,18)}else{bad()}}
    bump() skip() put(7,sub(d(),1)) emit() comma() expr()
   }else{
    put(4,4) emit() if ref(){bad()}else{}
   }
   end() put(7,sub(d(),1))
  }
  if eq(ch(),125){put(11,0)}else{scan()}
 }
 if get(280){if key(){bad()}else{}}else{result()}
 return 0
}
`);
  p=replace(p,' scan() result() expr()\n put(2,125) next()\n put(18,0)',' block() expr()\n put(2,125) next()\n put(18,0)');

  let r=replace(stateRoot.toString(),'if eq(byte(),7){}else{bad()}','if eq(byte(),8){}else{bad()}');
  // One lookahead byte, consumed by node() exactly once. Reuse the
  // expression writer and its complete fuel and depth checks for calls.
  r=replace(r,' fuel()\n return byte()',' fuel()\n if get(2159){put(2159,0)}else{byte()}\n return v()');
  r=replace(r,r.slice(r.indexOf('art param()'),r.indexOf('art hole()')),'');
  const comparison=r.slice(r.indexOf('  put(add(8,d()),v())\n  expr() push()'),r.indexOf('  if get(2160){}else{put(6,sub(d(),1))}'));
  assert(comparison.includes('put(3,156)'));
  // Expression holes occupy 2141..2156. Only use 2140 at expression
  // depth zero. Save the live hole per guard in 2157 or 2158 before
  // descent. 2089..2092 lie beyond the last possible body byte (2068).
  r=replace(r,'art frame()->Int{',`art block()->Int{
 if lt(byte(),3){}else{bad()}
 put(add(2090,get(2089)),v())
 if v(){}else{put(3,144) emit()}
 while get(add(2090,get(2089))){
  put(add(2090,get(2089)),sub(get(add(2090,get(2089))),1))
  byte() put(2159,1)
  if add(eq(v(),7),eq(v(),8)){
   if lt(get(2089),2){}else{bad()}
   node()
${comparison}
   put(6,0)
   put(3,133) emit() put(3,192) emit() put(3,15) emit() put(3,132) emit()
   put(2089,add(get(2089),1))
   hole() put(add(2156,get(2089)),get(2140))
   block()
   put(3,233) emit() put(5,0) word()
   put(2140,get(add(2156,get(2089)))) patch()
   put(add(2156,get(2089)),sub(get(2),4))
   block()
   put(2140,get(add(2156,get(2089)))) patch()
   put(2089,sub(get(2089),1))
  }else{
   if add(eq(v(),4),add(eq(v(),17),eq(v(),18))){}else{bad()}
   expr()
  }
  if add(d(),get(2159)){bad()}else{}
 }
 return 0
}
art frame()->Int{`);
  r=replace(r,' put(2161,0) expr()',' if lt(get(26),get(25)){block()}else{}\n put(2161,0) expr()');
  return {bumpParse:Buffer.from(p),bumpRoot:Buffer.from(r)};
}
module.exports={profiles};
