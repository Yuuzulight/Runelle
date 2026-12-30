'use strict';

const assert=require('node:assert/strict');
function replace(text,from,to) {
  assert.equal(text.split(from).length,2,from);
  return text.replace(from,to);
}

// Private v10. Numeric equality is an Int expression (21), distinct
// from the existing typed guard comparison (8).
function profiles(sources) {
  const {eatParse,eatRoot}=require('./eat-source').profiles(sources);
  let p=replace(eatParse.toString(),'put(4,9) emit() put(4,0) emit()\n while','put(4,10) emit() put(4,0) emit()\n while');
  const mul='if eq(key(),13996){put(4,3)}else{}';
  p=replace(p,mul,mul+'\n if eq(key(),177){put(4,21)}else{}');
  let r=replace(eatRoot.toString(),'if eq(byte(),9){}else{bad()}','if eq(byte(),10){}else{bad()}');
  r=replace(r,'if lt(v(),4){}else{bad()}','if add(lt(v(),4),eq(v(),21)){}else{bad()}');
  const start='      if eq(target(),1){';
  r=replace(r,start,'      if eq(target(),21){\n'+
    '       put(3,57) emit() put(3,200) emit() put(3,15) emit() put(3,148) emit()\n'+
    '       put(3,192) emit() put(3,15) emit() put(3,182) emit() put(3,192) emit()\n      }else{\n'+start);
  r=replace(r,'      put(4,28) jump()','      put(4,28) jump()\n      }');
  // One loop per program, alone at the top level of an art. Consume
  // two static call nodes. The loop flag (286) follows v9 scratch.
  p=replace(p,'  node()\n  if eq(key(),294){',[
    '  node()',
    '  if eq(key(),24388997){',
    '   if add(get(280),get(286)){bad()}else{}',
    '   if eq(get(get(284)),1){}else{bad()}',
    '   put(286,2) put(4,22) emit()',
    '   name() if ref(){bad()}else{} open() end() put(7,sub(d(),1))',
    '   put(2,123) next() node() name() if ref(){bad()}else{} open() end() put(7,sub(d(),1))',
    '   put(2,125) next()',
    '  }else{',
    '  if eq(key(),294){'
  ].join('\n'));
  p=replace(p,'   end() put(7,sub(d(),1))\n  }\n  if eq(ch(),125)',[
    '   end() put(7,sub(d(),1))',
    '  }',
    '  }',
    '  if eq(ch(),125)'
  ].join('\n'));
  p=replace(p,'  if eq(ch(),125){put(11,0)}else{scan()}\n }',
    '  if eq(ch(),125){put(11,0)}else{scan()}\n  if eq(get(286),2){put(286,1) if eq(key(),609900110){}else{bad()}}else{}\n }');
  // The writer has no input displacement. It fixes up the exit and
  // emits a backward jump to the start of the guard charge. one()
  // checks target ordinal and arity and emits one fuel debit per call.
  r=replace(r,'  byte() put(2159,1)',[
    '  byte() put(2159,1)',
    '  if eq(v(),22){',
    '   if eq(get(2095),1){}else{bad()}',
    '   if add(add(get(2089),get(2093)),get(2090)){bad()}else{}',
    '   if lt(get(7),62){}else{bad()}',
    '   put(2093,1) put(2159,0) put(7,add(get(7),2))',
    '   put(6,1) put(2094,get(2)) byte() one()',
    '   put(3,133) emit() put(3,192) emit() put(3,15) emit() put(3,132) emit() hole()',
    '   byte() one() put(3,233) emit() put(5,sub(get(2094),add(get(2),4))) word()',
    '   patch() put(6,0)',
    '  }else{'
  ].join('\n'));
  r=replace(r,'  if add(d(),get(2159))','  }\n  if add(d(),get(2159))');
  r=replace(r,' put(add(2090,get(2089)),v())',
    ' if get(2089){}else{put(2095,v())}\n put(add(2090,get(2089)),v())');
  return {spaceParse:Buffer.from(p),spaceRoot:Buffer.from(r)};
}
module.exports={profiles};
