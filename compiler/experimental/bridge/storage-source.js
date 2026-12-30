'use strict';

// Private v11. Adds an invocation-owned 256-byte frame in entry() for
// length (cell 3 -> [r12+0]), pending byte (cell 4 -> [r12+4]) and the
// 248-byte staging buffer (cells 32..279 -> [r12+8..255]).
// Zeroed before calling the scalar entry and scrubbed unconditionally on
// exit (normal return and every trap: overflow, division, limit, refusal, io).
//
// New prefix tags (preserving 0..22 identically):
//   23: get(3)
//   24: get(4)
//   25: put(3, expr)   (checked 0..248)
//   26: put(4, expr)   (checked 0..255)
//   27: put(idx, expr) (checked idx in 32..279, val in 0..255)
//   28: get(idx)       (checked idx in 32..279)
const assert=require('node:assert/strict');
function replace(text,from,to) {
  assert.equal(text.split(from).length,2,from);
  return text.replace(from,to);
}

// 109-byte SysV entry() verified byte-for-byte with GNU as.
// Zero-valued bytes remain zero because bootstrap cells start zeroed.
const ENTRY_BYTES=[
  [0,85],[1,65],[2,84],[3,72],[4,129],[5,236],[6,8],[7,1],
  [10,73],[11,137],[12,228],[13,87],[14,76],[15,137],[16,231],[17,49],[18,192],
  [19,185],[20,32],[24,252],[25,243],[26,72],[27,171],[28,95],
  [29,65],[30,187],[31,16],[32,39],[35,232],
  [40,72],[41,152],[42,233],[43,30],
  [47,184],[51,128],[52,233],[53,20],
  [57,184],[58,1],[61,128],[62,233],[63,10],
  [67,184],[68,2],[71,128],[72,233],
  [77,76],[78,137],[79,228],[80,80],[81,87],[82,76],[83,137],[84,231],
  [85,49],[86,192],[87,185],[88,32],[92,252],[93,243],[94,72],[95,171],
  [96,95],[97,88],[98,72],[99,129],[100,196],[101,8],[102,1],
  [105,65],[106,92],[107,93],[108,195]
];

function entryBody() {
  const puts=ENTRY_BYTES.map(([off,val])=>'put('+(512+off)+','+val+')');
  const lines=[];
  for (let i=0;i<puts.length;i+=8) lines.push(' '+puts.slice(i,i+8).join(' '));
  // call F_entry rel32 is at .text+36 -> out() offset 480+36 = 516 (<549).
  // Target is (109 + get(27)) - 40 = 69 + get(27).
  lines.push(' put(9,516) put(10,add(69,get(27))) half()');
  return lines.join('\n');
}

function allowed(x) {
  return [40,41,44,45,58,61,62,73,110,116,123,125].map(n=>'eq('+x+','+n+')')
    .reduce((a,b)=>'add('+a+','+b+')');
}

function profiles(sources) {
  const {spaceParse,spaceRoot}=require('./space-source').profiles(sources);
  let p=replace(spaceParse.toString(),'put(4,10) emit() put(4,0) emit()\n while','put(4,11) emit() put(4,0) emit()\n while');

  // Extend get(...) to accept get(3), get(4) and checked dynamic get(idx).
  const oldGet=`    if eq(key(),7348){
     node()
     if eq(ch(),48){put(4,14)}else{if eq(ch(),49){put(4,15)}else{if eq(ch(),50){put(4,19)}else{bad()}}}
     bump() skip() put(7,sub(d(),1)) emit()
    }else{`;
  p=replace(p,oldGet,`    if eq(key(),7348){
     node()
     if band(lt(47,ch()),lt(ch(),53)){
      put(285,sub(ch(),48)) bump()
      if digit(){
       if eq(get(285),0){bad()}else{}
       while digit(){
        if eq(get(285),214748364){if lt(ch(),56){}else{bad()}}else{
         if lt(get(285),214748364){}else{bad()}
        }
        put(285,add(mul(get(285),10),sub(ch(),48))) bump()
       }
       put(4,28) emit() put(4,0) emit()
       put(4,band(get(285),255)) emit()
       put(4,band(shr(get(285),8),255)) emit()
       put(4,band(shr(get(285),16),255)) emit()
       put(4,shr(get(285),24)) emit()
       put(7,sub(d(),1)) skip()
      }else{
       if eq(get(285),0){put(4,14)}else{
        if eq(get(285),1){put(4,15)}else{
         if eq(get(285),2){put(4,19)}else{
          if eq(get(285),3){put(4,23)}else{put(4,24)}
         }
        }
       }
       emit() put(7,sub(d(),1)) skip()
      }
     }else{
      put(4,28) emit() put(7,sub(d(),1)) expr()
     }
    }else{`);

  // Extend expression put(...) to accept put(3,x), put(4,x), and checked put(idx,x).
  // put(2,...) remains statement-only with the closed 12-literal domain.
  const oldExprPut=`     if eq(key(),17076){
      node()
      if eq(ch(),48){put(4,17)}else{if eq(ch(),49){put(4,18)}else{bad()}}
      bump() skip() put(7,sub(d(),1)) emit() comma() expr()
     }else{`;
  p=replace(p,oldExprPut,`     if eq(key(),17076){
      node()
      if band(lt(47,ch()),lt(ch(),53)){
       put(285,sub(ch(),48)) bump()
       if digit(){
        if eq(get(285),0){bad()}else{}
        while digit(){
         if eq(get(285),214748364){if lt(ch(),56){}else{bad()}}else{
          if lt(get(285),214748364){}else{bad()}
         }
         put(285,add(mul(get(285),10),sub(ch(),48))) bump()
        }
        put(4,27) emit() put(4,0) emit()
        put(4,band(get(285),255)) emit()
        put(4,band(shr(get(285),8),255)) emit()
        put(4,band(shr(get(285),16),255)) emit()
        put(4,shr(get(285),24)) emit()
        put(7,sub(d(),1)) skip()
       }else{
        if eq(get(285),0){put(4,17)}else{
         if eq(get(285),1){put(4,18)}else{
          if eq(get(285),3){put(4,25)}else{
           if eq(get(285),4){put(4,26)}else{bad()}
          }
         }
        }
        emit() put(7,sub(d(),1)) skip()
       }
      }else{
       put(4,27) emit() put(7,sub(d(),1)) expr()
      }
      comma() expr()
     }else{`);

  // Extend block statement put(...) to accept put(3,x), put(4,x), and checked put(idx,x).
  const oldStmtPut=`    node()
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
    }`;
  p=replace(p,oldStmtPut,`    node()
    if band(lt(47,ch()),lt(ch(),53)){
     put(285,sub(ch(),48)) bump()
     if digit(){
      if eq(get(285),0){bad()}else{}
      while digit(){
       if eq(get(285),214748364){if lt(ch(),56){}else{bad()}}else{
        if lt(get(285),214748364){}else{bad()}
       }
       put(285,add(mul(get(285),10),sub(ch(),48))) bump()
      }
      put(4,27) emit() put(4,0) emit()
      put(4,band(get(285),255)) emit()
      put(4,band(shr(get(285),8),255)) emit()
      put(4,band(shr(get(285),16),255)) emit()
      put(4,shr(get(285),24)) emit()
      put(7,sub(d(),1)) skip() comma() expr()
     }else{
      if eq(get(285),2){
       skip() put(7,sub(d(),1)) put(4,20) emit() comma() node()
       if eq(ch(),48){bad()}else{}
       put(285,0)
       while digit(){
        if lt(get(285),100){}else{bad()}
        put(285,add(mul(get(285),10),sub(ch(),48))) bump()
       }
       if ${allowed('get(285)')}{}else{bad()}
       put(4,get(285)) emit() put(7,sub(d(),1)) skip()
      }else{
       if eq(get(285),0){put(4,17)}else{
        if eq(get(285),1){put(4,18)}else{
         if eq(get(285),3){put(4,25)}else{put(4,26)}
        }
       }
       emit() put(7,sub(d(),1)) skip() comma() expr()
      }
     }
    }else{
     put(4,27) emit() put(7,sub(d(),1)) expr() comma() expr()
    }`);

  // --- Update writer to version 11 and 109-byte entry() ---
  let r=replace(spaceRoot.toString(),'if eq(byte(),10){}else{bad()}','if eq(byte(),11){}else{bad()}');

  // Relocate body storage 581 -> 621 so 621+1488=2109 < 2110.
  r=replace(r,'put(add(581,get(2)),get(3))','put(add(621,get(2)),get(3))');
  r=replace(r,'put(add(581,get(31)),band(get(5),255))','put(add(621,get(31)),band(get(5),255))');
  r=replace(r,'return put(add(582,get(31)),shr(get(5),8))','return put(add(622,get(31)),shr(get(5),8))');

  // Relocate v8/v10 block/loop scratch 2089..2095 -> 2110..2116.
  for (let i=0;i<=6;i++) r=r.replaceAll('20'+(89+i),String(2110+i));

  // Update entry() sizes and jump targets (69 -> 109, +40 delta).
  // overflow: 28 -> 47, limit: 48 -> 67, done: 58 -> 77, base+4: 73 -> 113.
  r=replace(r,'if eq(get(4),48){\n  put(3,136) emit()\n}else{\n  if eq(get(4),28){}else{bad()}',
    'if eq(get(4),67){\n  put(3,136) emit()\n}else{\n  if eq(get(4),47){}else{bad()}');
  r=replace(r,'put(5,sub(get(4),add(73,get(2))))','put(5,sub(get(4),add(113,get(2))))');
  r=replace(r,'put(4,48) return jump()','put(4,67) return jump()');
  r=replace(r,'put(4,28) jump()','put(4,47) jump()');
  r=replace(r,'put(5,sub(48,add(73,get(2))))','put(5,sub(67,add(113,get(2))))');
  r=r.replaceAll('put(5,sub(58,add(get(2),73)))','put(5,sub(77,add(get(2),113)))');
  r=replace(r,'put(9,160) put(10,add(69,get(2))) half()','put(9,160) put(10,add(109,get(2))) half()');
  r=replace(r,'put(9,424) put(10,add(69,get(2))) half()','put(9,424) put(10,add(109,get(2))) half()');
  r=replace(r,'while lt(get(8),add(549,get(2)))','while lt(get(8),add(589,get(2)))');

  // Replace entry() body bytes with the 109-byte frame prologue/scrub epilogue.
  const oldEntry=r.slice(r.indexOf('art entry()->Int{'),r.indexOf('art block()->Int{'));
  r=replace(r,oldEntry,'art entry()->Int{\n'+entryBody()+'\n return 0\n}\n');

  // Admit new statement tags 25, 26, 27 alongside 4, 17, 18 in block().
  r=replace(r,'if add(eq(v(),4),add(eq(v(),17),eq(v(),18))){}else{bad()}',
    'if add(add(eq(v(),4),add(eq(v(),17),eq(v(),18))),add(eq(v(),25),add(eq(v(),26),eq(v(),27)))){}else{bad()}');

  // Add expression handlers for tags 23..28.
  const anchor='   if add(eq(v(),17),eq(v(),18)){';
  const v11Expr=`   if add(eq(v(),23),eq(v(),24)){
    if add(eq(d(),16),eq(get(7),63)){bad()}else{}
    put(7,add(get(7),1)) fuel()
    put(3,65) emit() put(3,139) emit()
    if eq(v(),23){put(3,4) emit() put(3,36) emit()}else{put(3,68) emit() put(3,36) emit() put(3,4) emit()}
   }else{
   if add(eq(v(),25),eq(v(),26)){
    if add(eq(d(),16),eq(get(7),63)){bad()}else{}
    put(7,add(get(7),1)) fuel()
    put(add(8,d()),v()) expr()
    put(3,61) emit()
    if eq(target(),25){put(5,248) word()}else{put(5,255) word()}
    put(3,118) emit() put(3,10) emit()
    put(3,184) emit() put(5,-2147483645) word()
    put(3,233) emit() put(5,sub(77,add(get(2),113))) word()
    put(3,65) emit() put(3,137) emit()
    if eq(target(),25){put(3,4) emit() put(3,36) emit()}else{put(3,68) emit() put(3,36) emit() put(3,4) emit()}
    put(3,49) emit() put(3,192) emit()
   }else{
   if eq(v(),27){
    expr() push() expr() push()
    put(3,89) emit() put(3,88) emit()
    put(3,131) emit() put(3,232) emit() put(3,32) emit()
    put(3,61) emit() put(5,248) word()
    put(3,114) emit() put(3,10) emit()
    put(3,184) emit() put(5,-2147483645) word()
    put(3,233) emit() put(5,sub(77,add(get(2),113))) word()
    put(3,129) emit() put(3,249) emit() put(5,255) word()
    put(3,118) emit() put(3,10) emit()
    put(3,184) emit() put(5,-2147483645) word()
    put(3,233) emit() put(5,sub(77,add(get(2),113))) word()
    put(3,65) emit() put(3,136) emit() put(3,76) emit() put(3,4) emit() put(3,8) emit()
    put(3,49) emit() put(3,192) emit()
   }else{
   if eq(v(),28){
    expr()
    put(3,131) emit() put(3,232) emit() put(3,32) emit()
    put(3,61) emit() put(5,248) word()
    put(3,114) emit() put(3,10) emit()
    put(3,184) emit() put(5,-2147483645) word()
    put(3,233) emit() put(5,sub(77,add(get(2),113))) word()
    put(3,65) emit() put(3,15) emit() put(3,182) emit() put(3,68) emit() put(3,4) emit() put(3,8) emit()
   }else{
${anchor}`;
  r=replace(r,anchor,v11Expr);
  r=replace(r,'  }}}\n }\n return put(6,sub(d(),1))','  }}}}}}}\n }\n return put(6,sub(d(),1))');
  return {storageParse:Buffer.from(p),storageRoot:Buffer.from(r)};
}
module.exports={profiles,ENTRY_BYTES};
