'use strict';
const {sysvShiftText}=require('../x64');

// Private SysV pair only. Build the exact fallback first, including IR,
// signature and target checks. Never splice partial output into it.
function inlineText(ir,branches=false,terminal=false,dense=false) {
  const fallback=sysvShiftText(ir);
  if(ir.length<3) return fallback;
  const tables=[],bytes=[],refs=[],labels=new Map();
  const emit=hex=>bytes.push(...Buffer.from(hex,'hex'));
  const word=v=>bytes.push(v&255,v>>>8&255,v>>>16&255,v>>>24);
  function jump(op,label) {
    emit(op); refs.push([bytes.length,label]); word(0);
  }
  // Slots 0..3 are r8d..r11d. Slots 4..19 use 64 bytes below
  // unmodified RSP, within the Linux SysV leaf red zone.
  const refuse=Symbol();
  function slot(i,store) {
    if(i<0 || i>=20) throw refuse;
    if(i<4) {emit(store?'4189':'4489');bytes.push(store?192+i:192+i*8);}
    else {emit(store?'894424':'8b4424'); bytes.push(256-4*(i-3));}
  }
  // Count the root call and its two signature literals, then expand
  // every reachable call site including both sides of each branch.
  let remaining=1024-3;
  function visit([op,,id,args],base,top,otherwise=null) {
    if(--remaining<0) throw refuse;
    if(op==='repeat') {
      // Only a literal count outside the language domain is terminal.
      // Both arguments still run, including checked faults in the seed.
      const [kind,,count]=args[0];
      if(!terminal || kind!=='const' || (count>=0 && count<=10000)) throw refuse;
      visit(args[0],base,top);
      visit(args[1],base,top);
      return emit('b802000080c3'); // Limit, leaf RSP unchanged
    }
    const left=()=>visit(args[0],base,top);
    if(op==='const') {emit('b8');word(id);return;}
    if(op==='param') {
      if(base<0) emit(id?'89f0':'89f8');
      else slot(base+id,false);
      return;
    }
    if(op==='call') {
      for(const [i,arg] of args.entries()) {
        visit(arg,base,top+i);
        slot(top+i,true);
      }
      return visit(ir[id][2],top,top+args.length);
    }
    if(op==='if') {
      const plan=dense && require('./dense/plan')(args);
      if(plan) {
        const {param,start,values}=plan;
        const n=values.length-1;
        // n*(if,eq,param,key,value) + default. The first if was
        // counted above and the parameter is visited once below.
        remaining-=5*n-1;
        visit(param,base,top);
        if(start!==0) {
          if(start>=-128 && start<=127) {emit('83e8');bytes.push(start&255);}
          else {emit('2d');word(start);}
        }
        emit('83f8');bytes.push(n); // cmp eax,n (depth <=32)
        emit('b9');word(n);emit('0f43c1'); // unsigned clamp to default
        const table=Symbol();
        tables.push([table,values]);
        jump('488d0d',table); // lea rcx,[rip+disp32]
        return emit('8b0481');
      }
      const alt=Symbol(),end=Symbol();
      // The comparison's sole use is this lazy branch. Both operands
      // and the comparison itself still pass through the visit budget.
      if(branches && (args[0][0]==='lt'||args[0][0]==='eq'))
        visit(args[0],base,top,alt);
      else {left();emit('85c0');jump('0f84',alt);}
      visit(args[1],base,top);jump('e9',end);
      labels.set(alt,bytes.length);
      visit(args[2],base,top);labels.set(end,bytes.length);
      return;
    }
    left();
    if(op==='not') return emit('83f001');
    if(op==='div' && args[1][0]==='const') {
      const d=args[1][2];
      if(d>0 && !(d&(d-1))) {
        if(--remaining<0) throw refuse;
        if(d===1) return;
        emit('85c0');
        if(d<=128) {emit('8d48');bytes.push(d-1);}
        else {emit('8d88');word(d-1);}
        emit('0f48c1');
        if(d===2) return emit('d1f8');
        emit('c1f8');bytes.push(31-Math.clz32(d));return;
      }
    }
    slot(top,true);
    visit(args[1],base,top+1);
    emit('89c1');slot(top,false);
    if(op==='div') {
      const safe=Symbol();
      emit('85c9');jump('0f84','division');
      emit('83f9ff');jump('0f85',safe);
      emit('3d00000080');jump('0f84','overflow');
      labels.set(safe,bytes.length);return emit('99f7f9');
    }
    if(otherwise!==null) {
      // CMP sets signed SF/OF and equality ZF. No intervening writes.
      emit('39c8');
      return jump(op==='lt'?'0f8d':'0f85',otherwise);
    }
    if(op==='lt'||op==='eq') return emit(op==='lt'?'39c80f9cc00fb6c0':'39c80f94c00fb6c0');
    emit({add:'01c8',sub:'29c8',mul:'0fafc1'}[op]);jump('0f80','overflow');
  }
  try {visit(ir.at(-2)[2],-1,0);}
  catch(e) {if(e===refuse) return fallback; throw e;}
  emit('4898c3');
  labels.set('overflow',bytes.length);emit('b800000080c3');
  labels.set('division',bytes.length);emit('b801000080c3');
  for(const [table,values] of tables) {
    labels.set(table,bytes.length);
    for(const value of values) word(value);
  }
  const code=Buffer.from(bytes);
  for(const [at,label] of refs) {
    if(!labels.has(label)) throw new Error('Unresolved leaf label');
    code.writeInt32LE(labels.get(label)-at-4,at);
  }
  return code;
}
module.exports={inlineText};
