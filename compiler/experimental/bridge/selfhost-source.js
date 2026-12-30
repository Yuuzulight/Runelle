'use strict';

// Private v12. Lifts scalar compiler limits cleanly on top of v11
// (storage-source.js) without altering any v5..v11 or #219 pin:
//
//   New prefix tags (preserving 0..28):
//     29: numeric lt(a, b)   -> cmp eax,ecx; setl al; movzx eax,al
//     30: numeric band(a, b) -> and eax,ecx
//     31: numeric shr(a, b)  -> shr eax,cl
//     32: block if cond_expr { block } else { block }
//     22 (generalized): block while cond_expr { block } (unlimited & nested)
//
//   Lifted capacities:
//     source bytes:       8,192 -> 32,768
//     expression nodes:      63 ->  2,048
//     prefix buffer:        248 ->  4,096 bytes (cells 32..4127)
//     statements/block:       2 ->     32
//     loops/program:          1 -> unlimited (nested/sequential, depth <= 8)
//     body code bytes:    1,488 -> 16,384 (cells 621..17004, 32-bit patch())
//     declarations (arts):   41 ->     96
const assert=require('node:assert/strict');
function replace(text,from,to) {
  assert.equal(text.split(from).length,2,from);
  return text.replace(from,to);
}

function profiles(sources) {
  const {storageParse,storageRoot}=require('./storage-source').profiles(sources);
  let p=storageParse.toString();

  // Version byte 11 -> 12.
  p=replace(p,'put(4,11) emit() put(4,0) emit()\n while','put(4,12) emit() put(4,0) emit()\n while');

  // Source cap 8,192 -> 32,768; prefix buffer 248 -> 4,096; node cap 63 -> 2,048.
  p=replace(p,'if lt(get(1),8192){}else{bad()}','if lt(get(1),32768){}else{bad()}');
  p=replace(p,'if lt(get(3),248){}else{bad()}','if lt(get(3),4096){}else{bad()}');
  p=replace(p,'if add(lt(15,d()),lt(62,get(8))){bad()}else{}','if add(lt(15,d()),lt(2047,get(8))){bad()}else{}');

  // Relocate parser tables & scratch strictly above 32..4127:
  //   4130: block depth (0..8)
  //   4131..4139: count-byte positions per depth
  //   4140: current count-byte position scratch (was 284)
  //   4141: digit literal scratch (was 285)
  //   4200..4295: 96 declaration names (was 492..532)
  //   4296..4391: 96 declaration arities (was 533..573)
  p=replace(p,'lt(40,n())','lt(95,n())');
  p=replace(p,'get(add(492,get(16)))','get(add(4200,get(16)))');
  p=replace(p,'put(add(492,n()),key())','put(add(4200,n()),key())');
  p=replace(p,'get(add(533,get(14)))','get(add(4296,get(14)))');
  p=p.replaceAll('get(285)','get(4141)').replaceAll('put(285,','put(4141,');

  // Add lt (29), band (30), shr (31) to op().
  p=replace(p,'if eq(key(),177){put(4,21)}else{}',
    'if eq(key(),177){put(4,21)}else{}\n if eq(key(),404){put(4,29)}else{}\n if eq(key(),67012){put(4,30)}else{}\n if eq(key(),19730){put(4,31)}else{}');

  // Lift block() to 32 statements, depth <= 8, general while (22), and general if (32).
  const oldPBlock=p.slice(p.indexOf('art block()->Int{'),p.indexOf('art decl()->Int{'));
  const stmtPutBody=oldPBlock.slice(oldPBlock.indexOf('   open()\n   if eq(key(),17076){'),oldPBlock.indexOf('   end() put(7,sub(d(),1))'));
  const newPBlock=`art block()->Int{
 put(add(4131,get(4130)),add(32,get(3))) put(4,0) emit()
 if eq(ch(),125){put(11,0)}else{scan()}
 while mul(lt(0,key()),eq(eq(key(),609900110),0)){
  put(4140,get(add(4131,get(4130))))
  if lt(get(get(4140)),32){}else{bad()}
  put(get(4140),add(get(get(4140)),1))
  if eq(key(),24388997){
   if lt(get(4130),8){}else{bad()}
   put(4,22) emit()
   expr()
   put(4130,add(get(4130),1))
   put(2,123) next() block() put(2,125) next()
   put(4130,sub(get(4130),1))
  }else{
   if eq(key(),294){
    if lt(get(4130),8){}else{bad()}
    put(4,32) emit()
    expr()
    put(4130,add(get(4130),1))
    put(2,123) next() block() put(2,125) next()
    alt()
    put(2,123) next() block() put(2,125) next()
    put(4130,sub(get(4130),1))
   }else{
    node()
${stmtPutBody}    end() put(7,sub(d(),1))
   }
  }
  if eq(ch(),125){put(11,0)}else{scan()}
 }
 if get(4130){if key(){bad()}else{}}else{result()}
 return 0
}
`;
  p=replace(p,oldPBlock,newPBlock);

  // --- Writer v12 ---
  let r=storageRoot.toString();
  r=replace(r,'if eq(byte(),11){}else{bad()}','if eq(byte(),12){}else{bad()}');

  // Prefix input cap 248 -> 4,096; node cap 63 -> 2,048; decl cap 42 -> 97 (96 arts + entry).
  r=replace(r,'if lt(get(0),248){}else{bad()}','if lt(get(0),4096){}else{bad()}');
  r=replace(r,'if lt(get(7),63){}else{bad()}','if lt(get(7),2048){}else{bad()}');
  r=r.replaceAll('if lt(get(7),62){}else{bad()}','if lt(get(7),2047){}else{bad()}');
  r=r.replaceAll('eq(get(7),63)','eq(get(7),2048)');
  r=replace(r,'if lt(get(25),42){}else{bad()}','if lt(get(25),97){}else{bad()}');

  // Body code cap 1,488 -> 16,384 (cells 621..17004) + full 32-bit patch().
  r=replace(r,'if lt(get(2),1488){}else{bad()}','if lt(get(2),16384){}else{bad()}');
  r=replace(r,
    ' put(add(621,get(31)),band(get(5),255))\n return put(add(622,get(31)),shr(get(5),8))',
    ' put(add(621,get(31)),band(get(5),255))\n put(add(622,get(31)),band(shr(get(5),8),255))\n put(add(623,get(31)),band(shr(get(5),16),255))\n return put(add(624,get(31)),shr(get(5),24))');

  // Relocate writer tables strictly above 621+16384=17005:
  //   17100: block depth (0..8)
  //   17101..17109: remaining stmt count per depth
  //   17110..17119: loop head offset per depth
  //   17120..17129: block forward-fixup hole per depth
  //   17140..17199: expression hole() stack
  //   17259..17263: lookahead & flags
  //   17300..17396: 97 function offsets
  //   17400..17495: 96 function arities
  r=r.replaceAll('add(2140,','add(17140,');
  r=r.replaceAll('add(2164,','add(17300,');
  r=r.replaceAll('add(2206,','add(17400,');
  for (let i=0;i<=4;i++) r=r.replaceAll(String(2159+i),String(17259+i));

  // Add numeric lt (29), band (30), shr (31) to expr().
  r=replace(r,'if add(lt(v(),4),eq(v(),21)){}else{bad()}',
    'if add(add(lt(v(),4),eq(v(),21)),add(eq(v(),29),add(eq(v(),30),eq(v(),31)))){}else{bad()}');
  r=replace(r,'      if eq(target(),21){',`      if eq(target(),29){
       put(3,57) emit() put(3,200) emit() put(3,15) emit() put(3,156) emit()
       put(3,192) emit() put(3,15) emit() put(3,182) emit() put(3,192) emit()
      }else{
      if eq(target(),30){
       put(3,33) emit() put(3,200) emit()
      }else{
      if eq(target(),31){
       put(3,211) emit() put(3,232) emit()
      }else{
      if eq(target(),21){`);
  r=replace(r,'      put(4,47) jump()\n      }','      put(4,47) jump()\n      }}}}');

  // Replace writer block() to support 32 stmts, depth <= 8, general while (22), general if (32).
  const oldRBlock=r.slice(r.indexOf('art block()->Int{'),r.indexOf('art frame()->Int{'));
  const stmt20Body=oldRBlock.slice(oldRBlock.indexOf('   if eq(v(),20){'),oldRBlock.indexOf('  }\n  }\n  if add(d(),get(17259))'));
  const newRBlock=`art block()->Int{
 if lt(byte(),33){}else{bad()}
 put(add(17101,get(17100)),v())
 if v(){}else{put(3,144) emit()}
 while get(add(17101,get(17100))){
  put(add(17101,get(17100)),sub(get(add(17101,get(17100))),1))
  byte() put(17259,1)
  if eq(v(),22){
   if lt(get(17100),8){}else{bad()}
   put(17100,add(get(17100),1))
   put(add(17110,get(17100)),get(2))
   put(17259,0) expr()
   put(3,133) emit() put(3,192) emit() put(3,15) emit() put(3,132) emit()
   hole() put(add(17120,get(17100)),get(17140))
   block()
   put(3,233) emit() put(5,sub(get(add(17110,get(17100))),add(get(2),4))) word()
   put(17140,get(add(17120,get(17100)))) patch()
   put(17100,sub(get(17100),1))
  }else{
   if eq(v(),32){
    if lt(get(17100),8){}else{bad()}
    put(17259,0) expr()
    put(3,133) emit() put(3,192) emit() put(3,15) emit() put(3,132) emit()
    put(17100,add(get(17100),1))
    hole() put(add(17120,get(17100)),get(17140))
    block()
    put(3,233) emit() put(5,0) word()
    put(17140,get(add(17120,get(17100)))) patch()
    put(add(17120,get(17100)),sub(get(2),4))
    block()
    put(17140,get(add(17120,get(17100)))) patch()
    put(17100,sub(get(17100),1))
   }else{
${stmt20Body}   }
  }
  if add(d(),get(17259)){bad()}else{}
 }
 return 0
}
`;
  r=replace(r,oldRBlock,newRBlock);

  return {selfhostParse:Buffer.from(p),selfhostRoot:Buffer.from(r)};
}

module.exports={profiles};
