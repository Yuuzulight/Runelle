'use strict';
// Stage A diagnostic instrumentation only. The production compiler source
// is unchanged. All transforms require exact anchors in the pinned blob.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const SOURCE_COMMIT = 'b4910ab0640fab0088e2aeef75e6923da4090bdb';
const SOURCE_BLOB = '0d2b10d2075c2760f681f9ce4ce3b8dd7b9b1c30';
const K = Object.freeze({
  EXPR_BEGIN:1, EXPR_END:2, LITERAL:3, DIRECT_LITERAL:4, LOCAL:5,
  DIRECT_LOCAL:6, PARAM:7, DECL:8, SET:9, KILL:10, SCOPE_BEGIN:11,
  SCOPE_END:12, ART_BEGIN:13, ART_RETURN:14, ART_END:15, ROOT_BEGIN:16,
  ROOT_END:17, CONTROL_BEGIN:18, CONTROL_BODY:19, CONTROL_EDGE:20,
  CONTROL_ELSE:21, CONTROL_END:22, GUARD:23, CALL:24,
});
function instrument(source, { diagnostic=false, eventCap=1024, outputCap=262144 }={}) {
  const blob=createHash('sha1').update('blob '+Buffer.byteLength(source)+'\0').update(source).digest('hex');
  assert.equal(blob,SOURCE_BLOB,'proof-trace anchor source changed; re-audit transforms');
  assert.ok(Number.isInteger(eventCap)&&eventCap>=1&&eventCap<=1024);
  assert.ok(Number.isInteger(outputCap)&&outputCap>=16&&outputCap<=262144);
  const replace=(a,b)=>{
    const at=source.indexOf(a);assert.ok(at>=0,'missing exact anchor: '+a.slice(0,100));
    assert.equal(source.indexOf(a,at+a.length),-1,'duplicate exact anchor: '+a.slice(0,100));
    source=source.slice(0,at)+b+source.slice(at+a.length);
  };
  // 39 = recorder mode: 1 enabled, negative fallback reason. All high cells
  // are disjoint from baseline output when enabled. Header/event fields
  // below are fixed addresses; table writes have explicit bounds checks.
  const helpers=`
art pbyte()->Int {
  if eq(get(39),1) {
    if lt(0,get(2)) {
      if lt(get(0),0) {
        if lt(get(2),65538) { put(790528,sub(get(2),1)) put(790539,1) } else { put(39,-5) }
      } else {
        if lt(get(2),65537) { put(add(983040,sub(get(2),1)),get(0)) } else { put(39,-5) }
      }
    } else { put(39,-5) }
  } else {}
  return 0
}
art ptok()->Int {
  if eq(get(39),1) {
    if lt(0,get(2)) { put(790533,sub(get(2),1)) } else { put(39,-6) }
  } else {}
  return 0
}
art pecap()->Int {
  if eq(get(39),1) {
    if band(eq(lt(get(3),0),0),lt(get(3),${outputCap})) {} else { put(39,-4) }
  } else {}
  return 0
}
art pwcap()->Int {
  if eq(get(39),1) {
    if band(eq(lt(get(5),0),0),lt(get(5),${outputCap-3})) {} else { put(39,-4) }
  } else {}
  return 0
}
art pnew()->Int {
  if eq(get(39),1) {
    put(790544,0) put(790545,get(790533)) put(790546,get(790533)) put(790547,get(3))
    put(790548,0) put(790549,0) put(790550,0) put(790551,get(790537))
  } else {}
  return 0
}
art pevt()->Int {
  if eq(get(39),1) {
    if band(eq(lt(get(790529),0),0),lt(get(790529),${eventCap})) {
      put(790552,add(791552,mul(8,get(790529))))
      if band(eq(lt(get(790552),791552),0),lt(add(get(790552),7),799744)) {
        put(get(790552),get(790544))
        put(add(get(790552),1),get(790545))
        put(add(get(790552),2),get(790546))
        put(add(get(790552),3),get(790547))
        put(add(get(790552),4),get(790548))
        put(add(get(790552),5),get(790549))
        put(add(get(790552),6),get(790550))
        put(add(get(790552),7),get(790551))
        put(790529,add(get(790529),1))
      } else { put(39,-6) }
    } else { put(39,-3) }
  } else {}
  return 0
}
art pxid()->Int {
  if eq(get(39),1) {
    if band(lt(0,get(790530)),lt(get(790530),129)) { put(790553,get(add(790599,get(790530)))) } else { put(39,-6) }
  } else {}
  return 0
}
art pxpos()->Int {
  if eq(get(39),1) {
    pxid()
    if eq(get(39),1) {
      if band(lt(0,get(790553)),eq(lt(get(790529),get(790553)),0)) {
        put(790555,get(add(791545,mul(8,get(790553)))))
      } else { put(39,-6) }
    } else {}
  } else {}
  return 0
}
art pxbeg()->Int {
  if eq(get(39),1) {
    if get(44) { put(39,-2) } else {
      if band(eq(lt(get(790530),0),0),lt(get(790530),128)) {
        pnew() put(790544,1) put(790549,get(1))
        if get(790530) { pxid() if eq(get(39),1) { put(790548,get(790553)) } else {} } else {}
        pevt()
        if eq(get(39),1) {
          put(add(790600,get(790530)),get(790529)) put(790530,add(get(790530),1))
        } else {}
      } else { put(39,-3) }
    }
  } else {}
  return 0
}
art pxend()->Int {
  if eq(get(39),1) {
    pxid() pxpos()
    if eq(get(39),1) {
      pnew() put(790544,2) put(790545,get(790555)) put(790548,get(790553)) put(790549,get(60))
      pevt() if eq(get(39),1) { put(790530,sub(get(790530),1)) } else {}
    } else {}
  } else {}
  return 0
}
art plit()->Int {
  if eq(get(39),1) {
    pxid() pxpos() if eq(get(39),1) {
      pnew() put(790544,3) put(790545,get(790555)) put(790546,sub(get(2),1)) put(790548,get(790553)) put(790549,get(6)) pevt()
    } else {}
  } else {}
  return 0
}
art pdlit()->Int {
  if eq(get(39),1) {
    pxid() if eq(get(39),1) {
      pnew() put(790544,4) put(790545,get(790554)) put(790546,sub(get(2),1)) put(790548,get(790553)) put(790549,get(6)) pevt()
    } else {}
  } else {}
  return 0
}
art ploc()->Int {
  if eq(get(39),1) {
    pxid() pxpos()
    if eq(get(39),1) {
      if band(lt(0,get(42)),lt(get(42),17)) {
        pnew() put(790544,5) put(790545,get(790555)) put(790548,get(790553))
        put(790549,get(add(790983,get(42)))) put(790550,get(42)) pevt()
      } else { put(39,-6) }
    } else {}
  } else {}
  return 0
}
art pdlc()->Int {
  if eq(get(39),1) {
    pxid() if eq(get(39),1) {
      if band(lt(0,get(47)),lt(get(47),17)) {
        pnew() put(790544,6) put(790546,sub(get(2),1)) put(790548,get(790553))
        put(790549,get(add(790983,get(47)))) put(790550,get(47)) pevt()
      } else { put(39,-6) }
    } else {}
  } else {}
  return 0
}
art pparm()->Int {
  if eq(get(39),1) {
    pxid() pxpos() if eq(get(39),1) {
      pnew() put(790544,7) put(790545,get(790555)) put(790548,get(790553)) put(790549,get(82)) pevt()
    } else {}
  } else {}
  return 0
}
art pdecl()->Int {
  if eq(get(39),1) {
    if band(eq(lt(get(40),0),0),lt(get(40),16)) {
      pnew() put(790544,8) put(790545,get(790534)) put(790548,add(get(40),1)) put(790549,get(46)) put(790550,get(add(99,get(7))))
      pevt() if eq(get(39),1) { put(add(790984,get(40)),get(790529)) } else {}
    } else { put(39,-6) }
  } else {}
  return 0
}
art pset()->Int {
  if eq(get(39),1) {
    put(790556,get(add(99,get(7))))
    if band(lt(0,get(790556)),lt(get(790556),17)) {
      pnew() put(790544,9) put(790545,get(790534)) put(790548,get(790556)) put(790549,get(add(790983,get(790556)))) pevt()
    } else { put(39,-6) }
  } else {}
  return 0
}
art pkill()->Int {
  if eq(get(39),1) {
    if band(lt(0,get(40)),lt(get(40),17)) {
      pnew() put(790544,10) put(790548,get(40)) put(790549,get(add(790983,get(40)))) pevt()
      if eq(get(39),1) { put(add(790983,get(40)),0) } else {}
    } else { put(39,-6) }
  } else {}
  return 0
}
art psbeg()->Int {
  if eq(get(39),1) {
    if band(eq(lt(get(790532),0),0),lt(get(790532),128)) {
      pnew() put(790544,11)
      if get(790532) { put(790548,get(add(790855,get(790532)))) } else {}
      pevt() if eq(get(39),1) {
        put(add(790856,get(790532)),get(790529)) put(790532,add(get(790532),1))
      } else {}
    } else { put(39,-3) }
  } else {}
  return 0
}
art psend()->Int {
  if eq(get(39),1) {
    if band(lt(0,get(790532)),lt(get(790532),129)) {
      pnew() put(790544,12) put(790548,get(add(790855,get(790532)))) pevt()
      if eq(get(39),1) { put(790532,sub(get(790532),1)) } else {}
    } else { put(39,-6) }
  } else {}
  return 0
}
art pabeg()->Int {
  if eq(get(39),1) {
    pnew() put(790544,13) put(790545,get(790535)) put(790548,get(12)) put(790549,get(80))
    put(790550,band(get(add(1399,get(11))),16777215)) pevt()
    if eq(get(39),1) {
      if band(lt(0,get(11)),lt(get(11),513)) {
        put(790537,get(790529)) put(add(790999,get(11)),get(790529))
      } else { put(39,-3) }
    } else {}
  } else {}
  return 0
}
art parret()->Int {
  if eq(get(39),1) {
    pnew() put(790544,14) put(790548,get(790537)) put(790549,get(60)) pevt()
  } else {}
  return 0
}
art paend()->Int {
  if eq(get(39),1) {
    pnew() put(790544,15) put(790548,get(790537)) pevt()
    if eq(get(39),1) { put(790537,0) } else {}
  } else {}
  return 0
}
art prbeg()->Int {
  if eq(get(39),1) {
    pnew() put(790544,16) pevt()
    if eq(get(39),1) { put(790537,get(790529)) } else {}
  } else {}
  return 0
}
art prend()->Int {
  if eq(get(39),1) {
    pnew() put(790544,17) put(790548,get(790537)) pevt()
    if eq(get(39),1) { put(790537,0) } else {}
  } else {}
  return 0
}
art pcb()->Int {
  if eq(get(39),1) {
    if band(eq(lt(get(790531),0),0),lt(get(790531),128)) {
      pnew() put(790544,18) put(790549,get(1))
      if get(790531) { put(790548,get(add(790727,get(790531)))) } else {}
      pevt() if eq(get(39),1) {
        put(add(790728,get(790531)),get(790529)) put(790531,add(get(790531),1))
      } else {}
    } else { put(39,-3) }
  } else {}
  return 0
}
art pcid()->Int {
  if eq(get(39),1) {
    if band(lt(0,get(790531)),lt(get(790531),129)) { put(790557,get(add(790727,get(790531)))) } else { put(39,-6) }
  } else {}
  return 0
}
art pcth()->Int {
  if eq(get(39),1) {
    pcid() if eq(get(39),1) {
      pnew() put(790544,19) put(790548,get(790557)) put(790549,get(add(99,get(7)))) pevt()
    } else {}
  } else {}
  return 0
}
art pcbk()->Int {
  if eq(get(39),1) {
    pcid() if eq(get(39),1) { pnew() put(790544,20) put(790548,get(790557)) pevt() } else {}
  } else {}
  return 0
}
art pcel()->Int {
  if eq(get(39),1) {
    pcid() if eq(get(39),1) { pnew() put(790544,21) put(790548,get(790557)) pevt() } else {}
  } else {}
  return 0
}
art pcend()->Int {
  if eq(get(39),1) {
    pcid() if eq(get(39),1) {
      pnew() put(790544,22) put(790548,get(790557)) pevt()
      if eq(get(39),1) { put(790531,sub(get(790531),1)) } else {}
    } else {}
  } else {}
  return 0
}
art pguard()->Int {
  if eq(get(39),1) {
    pxid() if eq(get(39),1) {
      pnew() put(790544,23) put(790548,get(790553)) put(790549,get(add(99,get(7))))
      put(790550,eq(band(get(45),band(get(59),get(37))),0)) pevt()
    } else {}
  } else {}
  return 0
}
art pcall()->Int {
  if eq(get(39),1) {
    pxid() if eq(get(39),1) {
      put(790563,band(get(add(99,get(7))),16777215)) put(790562,0) put(790564,0)
      if lt(get(11),513) {
        while lt(get(790562),get(11)) {
          if eq(get(790563),band(get(add(1400,get(790562))),16777215)) {
            put(790564,get(add(791000,get(790562)))) put(790562,get(11))
          } else { put(790562,add(get(790562),1)) }
        }
        if get(790564) {
          pnew() put(790544,24) put(790548,get(790553)) put(790549,get(790563)) put(790550,get(790564)) pevt()
        } else { put(39,-6) }
      } else { put(39,-3) }
    } else {}
  } else {}
  return 0
}
art pvalid()->Int {
  if eq(get(39),1) {
    if add(add(get(790530),get(790531)),add(get(790532),get(790537))) { put(39,-6) } else {}
    if eq(get(39),1) {
      if get(790539) {} else { put(39,-6) }
      if eq(get(39),1) { put(790558,0) } else {}
      while band(eq(get(39),1),lt(get(790558),16)) {
        if get(add(790984,get(790558))) { put(39,-6) } else {}
        if eq(get(39),1) { put(790558,add(get(790558),1)) } else {}
      }
    } else {}
    if eq(get(39),1) {
      put(790558,0)
      while band(eq(get(39),1),lt(get(790558),get(790529))) {
        put(790559,add(791552,mul(8,get(790558))))
        if band(eq(lt(get(790559),791552),0),lt(add(get(790559),7),799744)) {
          if band(lt(0,get(get(790559))),lt(get(get(790559)),25)) {} else { put(39,-6) }
          if eq(get(39),1) {
            if band(eq(lt(get(add(get(790559),1)),0),0),eq(lt(get(790528),get(add(get(790559),2))),0)) {} else { put(39,-6) }
          } else {}
          if eq(get(39),1) {
            if lt(get(add(get(790559),2)),get(add(get(790559),1))) { put(39,-6) } else {}
          } else {}
          if eq(get(39),1) {
            if band(eq(lt(get(add(get(790559),3)),0),0),eq(lt(get(3),get(add(get(790559),3))),0)) {} else { put(39,-6) }
          } else {}
        } else { put(39,-6) }
        if eq(get(39),1) { put(790558,add(get(790558),1)) } else {}
      }
    } else {}
  } else {}
  return 0
}
`;
  // Every high-region helper is active only while complete writes fit;
  // pcap checks full byte/word span before unchanged production writes.
  replace('art bump()->Int {',helpers+'art bump()->Int {');
  replace('  put(2,add(get(2),1))\n  if lt(65537,get(2))','  put(2,add(get(2),1)) pbyte()\n  if lt(65537,get(2))');
  replace('art scan()->Int {\n  while space() { bump() }','art scan()->Int {\n  while space() { bump() } ptok()');
  replace('art emit()->Int {\n  put(add(4096,pc()),get(4))','art emit()->Int {\n  pecap() put(add(4096,pc()),get(4))');
  replace('art word()->Int {\n  put(add(4096,get(5)),band(get(6),255))','art word()->Int {\n  pwcap() put(add(4096,get(5)),band(get(6),255))');
  replace('  if get(45) { put(29,2) put(30,get(6)) } else {}\n  put(4,184)','  if get(45) { put(29,2) put(30,get(6)) } else {}\n  plit() put(4,184)');
  replace('art rcheck()->Int { if band','art rcheck()->Int { pguard() if band');
  replace('art immrhs()->Int {\n  put(60,0)\n  digits() put(55,get(6)) put(56,get(6)) rngop()','art immrhs()->Int {\n  if eq(get(39),1) { put(790554,get(790533)) } else {}\n  put(60,0)\n  digits() pdlit() put(55,get(6)) put(56,get(6)) rngop()');
  replace('art locop()->Int {\n  if band','art locop()->Int {\n  pdlc() if band');
  replace('art value()->Int {\n  put(29,0)\n  if local() {','art value()->Int {\n  put(29,0)\n  if local() {\n    ploc()');
  replace('  } else { param() rngunk() }\n  return 0\n}\nart leave','  } else { param() pparm() rngunk() }\n  return 0\n}\nart leave');
  replace('  while lt(get(add(3800,sp())),get(40)) {\n    regend() flend()','  while lt(get(add(3800,sp())),get(40)) {\n    pkill() regend() flend()');
  replace('    if add(get(40),get(80)) {} else { put(4,93) emit() }\n  }\n  return 0\n}\nart arity','    if add(get(40),get(80)) {} else { put(4,93) emit() }\n  }\n  psend() return 0\n}\nart arity');
  replace('art expr()->Int {\n  put(60,0)','art expr()->Int {\n  pxbeg() put(60,0)');
  replace('    if eq(top(),-2) {\n      named()','    if eq(top(),-2) {\n      if eq(get(39),1) { put(39,-2) } else {}\n      named()');
  replace('              guard() put(4,232) emit()','              guard() pcall() put(4,232) emit()');
  replace('  if eq(tok(),46) {\n    if lt(sub(get(60),1),32)','  if eq(tok(),46) {\n    if eq(get(39),1) { put(39,-2) } else {}\n    if lt(sub(get(60),1),32)');
  replace('    put(60,0) rngunk() put(29,0)\n  } else {}\n  return 0\n}\nart setv','    put(60,0) rngunk() put(29,0)\n  } else {}\n  pxend() return 0\n}\nart setv');
  replace('  flset() pop()\n  return 0\n}\nart stmt','  pset() flset() pop()\n  return 0\n}\nart stmt');
  replace('art stmt()->Int {\n  if add','art stmt()->Int {\n  if eq(get(39),1) { put(790534,get(790533)) } else {}\n  if add');
  replace('      regnew() flnew()\n      put(add(3700,get(40)),top())','      regnew() flnew() pdecl()\n      put(add(3700,get(40)),top())');
  replace('      if get(46) { bad() } else {}\n      if add(eq(tok(),40)','      if get(46) { bad() } else {}\n      if eq(get(39),1) { put(39,-2) } else {}\n      if add(eq(tok(),40)');
  replace('art body()->Int {\n  put(add(3800,sp()),get(40))','art body()->Int {\n  psbeg() put(add(3800,sp()),get(40))');
  replace('      save() put(8,tok()) push() scan()','      pcb() save() put(8,tok()) push() scan()');
  replace('      if band(get(18),eq(get(add(98,sp())),24389253)) { tick() } else {}\n      if eq(tok(),123)','      if band(get(18),eq(get(add(98,sp())),24389253)) { tick() } else {}\n      pcth() if eq(tok(),123)');
  replace('      put(14,get(sub(add(99,sp()),1)))\n      put(4,233) emit()','      put(14,get(sub(add(99,sp()),1)))\n      pcbk() put(4,233) emit()');
  replace('        fix() pop() pop()\n      } else {\n        flthen()','        fix() pop() pop() pcend()\n      } else {\n        flthen()');
  replace('        put(8,get(15)) push()\n        if eq(tok(),176997)','        put(8,get(15)) push()\n        pcel() if eq(tok(),176997)');
  replace('body() leave() if eq(tok(),125) { scan() } else { bad() } fljoin() fix()','body() leave() if eq(tok(),125) { scan() } else { bad() } fljoin() fix() pcend()');
  replace('art decl()->Int {\n  put(27,0)','art decl()->Int {\n  if eq(get(39),1) { put(790535,get(790533)) } else {}\n  put(27,0)');
  replace('  result()\n  if eq(tok(),123)','  result()\n  if eq(get(39),1) { if eq(shr(get(add(1399,get(11))),24),0) {} else { put(39,-2) } } else {}\n  pabeg() if eq(tok(),123)');
  replace('  sumadd() put(28,0)','  parret() sumadd() put(28,0)');
  replace('leave() if add(get(52),get(20)) { bad() } else {} finish() if eq(tok(),125)','leave() if add(get(52),get(20)) { bad() } else {} finish() paend() if eq(tok(),125)');
  replace('art main()->Int {\n  header()','art main()->Int {\n  put(39,1) header()');
  replace('  put(4,65) emit() put(4,190) emit() put(6,512) imm()','  if get(45) {} else { put(39,-1) }\n  put(4,65) emit() put(4,190) emit() put(6,512) imm()');
  replace('    if eq(tok(),get(17)) { decl() } else { if eq(get(17),1876) { record() }','    if eq(tok(),get(17)) { decl() } else { if eq(get(17),1876) { if eq(get(39),1) { put(39,-2) } else {} record() }');
  replace('    scan() put(37,1)\n    put(5,get(19))','    prbeg() scan() put(37,1)\n    put(5,get(19))');
  replace('    put(4,195) emit()\n  } else {\n    if lookup() {} else { bad() }','    put(4,195) emit() prend()\n  } else {\n    if lookup() {} else { bad() }');
  replace('  if eq(tok(),-1) {} else { bad() }\n  put(16,0)','  if eq(tok(),-1) {} else { bad() }\n  pvalid() put(16,0)');
  if(diagnostic) {
    const diag=`
art pwrd()->Int {
  write(band(get(790560),255)) write(band(shr(get(790560),8),255))
  write(band(shr(get(790560),16),255)) write(band(shr(get(790560),24),255))
  return 0
}
art pdiag()->Int {
  write(80) write(84) write(49) write(0)
  put(790560,get(39)) pwrd() put(790560,get(3)) pwrd()
  if eq(get(39),1) {
    put(790560,get(790528)) pwrd() put(790560,get(790529)) pwrd()
    put(790561,0)
    while lt(get(790561),get(790528)) {
      write(get(add(983040,get(790561)))) put(790561,add(get(790561),1))
    }
    put(790561,0)
    while lt(get(790561),mul(8,get(790529))) {
      put(790560,get(add(791552,get(790561)))) pwrd() put(790561,add(get(790561),1))
    }
  } else {}
  return 0
}
`;
    // Diagnostic fallback cannot write high scratch if output has overlapped
    // the reservations. Print signed low-cell mode and raw byte length with
    // direct writes, no high metadata reads/writes at all when disabled.
    const guarded=diag.replace('  put(790560,get(39)) pwrd() put(790560,get(3)) pwrd()',`  write(band(get(39),255)) write(band(shr(get(39),8),255)) write(band(shr(get(39),16),255)) write(band(shr(get(39),24),255))
  write(band(get(3),255)) write(band(shr(get(3),8),255)) write(band(shr(get(3),16),255)) write(band(shr(get(3),24),255))`);
    replace('art main()->Int {',guarded+'art main()->Int {');
    replace('  pvalid() put(16,0)\n  while lt(get(16),pc()) {\n    write(get(add(4096,get(16))))\n    put(16,add(get(16),1))\n  }\n  return 0','  pvalid() pdiag()\n  return 0');
  }
  assert.ok(Buffer.byteLength(source)<=65536,'instrumented bootstrap source exceeds source limit');
  return source;
}
module.exports={instrument,K,SOURCE_COMMIT,SOURCE_BLOB};
