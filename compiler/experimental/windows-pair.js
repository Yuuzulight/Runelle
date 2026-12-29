'use strict';

// Private Windows x64 experiment. Deliberately not the closed-entry COFF
// emitter or CLI. Verified leaf shapes only; no imports, memory accesses,
// stack operations, pointers, host effects or externally supplied code.
const {lower,verify}=require('../scalar');
function pairIR(source,target){
  if(target!=='windows-x64')throw new Error('Unsupported target');
  if(typeof source!=='string'||Buffer.byteLength(source)>65536)throw new Error('Invalid source');
  const ir=lower(source);verify(ir);
  const [op,type,id,args]=ir.at(-1)[2];
  if(op!=='call'||type!=='Int'||id!==ir.length-2||args.length!==2||
    !args.every(([o,t,v])=>o==='const'&&t==='Int'&&v===0)||
    ir[id][0].length!==2||ir[id][0].some(t=>t!=='Int'))throw new Error('Invalid pair entry');
  const param=n=>n[0]==='param'&&n[1]==='Int';
  const atom=n=>param(n)||(n[0]==='const'&&n[1]==='Int');
  const [kind,,stepId,terms]=ir[id][2];
  function terminal(node){
    const [op,,,xs]=node;
    if(atom(node))return{kind:'atom',value:node};
    if(['add','sub','mul','div'].includes(op)&&xs.every(param))
      return{kind:op,left:xs[0][2],right:xs[1][2]};
    if(op==='div'&&param(xs[0])&&xs[1][0]==='const'){
      const d=xs[1][2];
      if(d>0&&(d&(d-1))===0)return{kind:'power2',left:xs[0][2],divisor:d};
    }
    if(['add','sub','mul'].includes(op)&&xs.every(atom)&&xs.some(param))
      return{kind:'adjust',op,leftAtom:xs[0],rightAtom:xs[1]};
    return null;
  }
  if(ir.length===2){
    const leaf=terminal(ir[id][2]);
    if(leaf)return leaf;
    // Only a terminal lazy conditional, with a comparison of two Int
    // atoms and terminal leaf results. No nested control, call or loop
    // in an arm. A complete path spends at most ten fuel nodes.
    if(kind==='if'&&['lt','eq'].includes(terms[0][0])&&terms[0][3].every(atom)){
      const yes=terminal(terms[1]),no=terminal(terms[2]);
      if(yes&&no)return{kind:'conditional',compare:terms[0][0],test:terms[0][3],yes,no};
    }
  }
  // Exactly the terminal sum shape qualified in Linux #116: count and
  // seed are distinct formals, and the step adds accumulator and index.
  if(ir.length===3&&kind==='repeat'&&stepId===0&&terms.every(param)&&terms[0][2]!==terms[1][2]){
    const [step,,,xs]=ir[stepId][2];
    if(step==='add'&&xs.every(param)&&xs[0][2]!==xs[1][2])return{kind:'sum',count:terms[0][2],seed:terms[1][2]};
    // One compound terminal-repeat step, checked on every iteration.
    // The comparison and both arms have only Int atoms; each arm
    // contains exactly one checked add/sub/mul. A complete selected
    // step always charges seven nodes, with no earlier possible fault.
    const checked=n=>['add','sub','mul'].includes(n[0])&&n[3].every(atom)&&n[3].some(param);
    if(step==='if'&&['lt','eq'].includes(xs[0][0])&&xs[0][3].every(atom)&&checked(xs[1])&&checked(xs[2])){
      return{kind:'compound',count:terms[0][2],seed:terms[1][2],
        compare:xs[0][0],test:xs[0][3],yes:xs[1],no:xs[2]};
    }
  }
  throw new Error('Unsupported Windows pair leaf');
}
function emitPair(shape){
  const bytes=[],refs=[],labels=new Map();
  const emit=h=>bytes.push(...Buffer.from(h,'hex'));
  const imm=n=>bytes.push(n&255,n>>>8&255,n>>>16&255,n>>>24);
  const mark=n=>{if(labels.has(n))throw new Error('Duplicate label');labels.set(n,bytes.length);};
  function branch(op,label){bytes.push(op);refs.push([bytes.length,label]);bytes.push(0);}
  const fromEax=i=>emit(i===0?'8bc1':'8bc2'); // signed low32 of RCX/RDX
  const fromR8=i=>emit(i===0?'448bc1':'448bc2');
  const fromR9=i=>emit(i===0?'448bc9':'448bca');
  const ok=()=>emit('4898c3'); // sign extend result, RET
  function fault(label,value){mark(label);emit('b8');imm(value);emit('c3');}
  function loadAtom(node,right){
    if(node[0]==='param'){if(right)fromR8(node[2]);else fromEax(node[2]);}
    else{emit(right?'41b8':'b8');imm(node[2]);}
  }
  // Shared leaf result emitter. Prefix labels per selected arm so only
  // its checked operation can fault. Parameter registers remain intact
  // through the comparison; division may clobber EDX only after choice.
  function result(s,prefix=''){
    const over=prefix+'overflow',divide=prefix+'divide',division=prefix+'division';
    if(s.kind==='atom'){
      loadAtom(s.value,false);ok();return;
    }
    if(s.kind==='power2'){
      fromEax(s.left);const d=s.divisor;
      if(d!==1){
        emit('85c0');
        if(d-1<=127){emit('8d50');bytes.push(d-1);}
        else{emit('8d90');imm(d-1);}
        emit('0f48c2');
        if(d===2)emit('d1f8');else{emit('c1f8');bytes.push(31-Math.clz32(d));}
      }
      ok();return;
    }
    const op=s.kind==='adjust'?s.op:s.kind;
    if(s.kind==='adjust'){loadAtom(s.leftAtom,false);loadAtom(s.rightAtom,true);}
    else{fromEax(s.left);fromR8(s.right);}
    if(op==='div'){
      emit('4585c0');branch(0x74,division);
      emit('4183f8ff');branch(0x75,divide);
      emit('3d');imm(0x80000000);branch(0x74,over);
      mark(divide);emit('9941f7f8');
    }else{
      emit({add:'4103c0',sub:'412bc0',mul:'410fafc0'}[op]);
      branch(0x70,over);
    }
    ok();fault(over,0x80000000);
    if(op==='div')fault(division,0x80000001);
  }
  if(shape.kind==='sum'){
    // Windows x64 has RCX/RDX arguments and RDI/RSI are nonvolatile.
    // Use R8D/R9D and ECX as index, all volatile. No shadow-space use or
    // internal calls. The root call/arguments and repeat/inputs cost 6;
    // each step costs 3. The 3332nd step cannot complete.
    const steps=Math.floor((10000-6)/3);
    fromR8(shape.count);fromR9(shape.seed);
    emit('4181f8');imm(steps);branch(0x77,'slow'); // unsigned accepts only 0..3331
    emit('418d40ff410fafc0d1e84103c1');branch(0x70,'slow'); // monotone checked sum
    ok();
    mark('slow');emit('4181f8');imm(10000);branch(0x77,'limit');
    emit('418bc133c9'); // eax=seed; ecx=0
    mark('next');emit('81f9');imm(steps);branch(0x74,'limit');
    emit('03c1');branch(0x70,'overflow');
    emit('ffc1413bc8');branch(0x72,'next');
    ok();fault('overflow',0x80000000);fault('limit',0x80000002);
  }else if(shape.kind==='compound'){
    // All values remain in Windows volatile registers: count R8D,
    // accumulator R9D, index R10D. Scratch EAX/ECX evaluate a
    // comparison or selected checked operation; no stack or calls.
    // Repeat count validation follows input evaluation, before any
    // step. A successful complete path costs 6 + 7*count. The only
    // possible fault in a selected step is its final checked
    // arithmetic. If fewer than 7 units remain, Limit precedes it.
    // Completion must be tested *before* budget exhaustion so count
    // exactly floor((10000-6)/7) succeeds.
    const steps=Math.floor((10000-6)/7);
    fromR8(shape.count);fromR9(shape.seed);
    // Normalize only a checked adjustment of the current accumulator.
    // ADD commutes two total Int atoms, and SUB(x,k) is the exact same
    // signed Int32 operation as ADD(x,-k) when the negated literal fits.
    // Never normalize SUB(x,INT_MIN), variable subtraction, a different
    // destination expression or non-additive arithmetic. Both source
    // paths must qualify, with the same seven-node fuel charge above.
    const acc=n=>n[0]==='param'&&n[2]===0;
    function adjustment(n){
      const [l,r]=n[3];
      if(n[0]==='add'){
        if(acc(l))return r;
        if(acc(r))return l;
      }else if(n[0]==='sub'&&acc(l)&&r[0]==='const'&&r[2]!==-2147483648)
        return ['const','Int',-r[2],[]];
      return null;
    }
    const yes=adjustment(shape.yes),no=adjustment(shape.no);
    // A signed cut stays invariant if each successful update moves
    // weakly away from it. The index starts at zero and never decreases.
    // Only use a total delta representable for EVERY complete count.
    const bounded=d=>d&&d[0]==='const'&&Math.abs(d[2])*steps<=2147483647;
    const rising=d=>bounded(d)?d[2]>=0:d&&d[0]==='param'&&d[2]===1;
    const falling=d=>bounded(d)&&d[2]<=0;
    const [l,r]=shape.test;
    if(shape.compare==='lt'&&(
        (l[0]==='const'&&acc(r)&&rising(yes)&&falling(no))||
        (acc(l)&&r[0]==='const'&&falling(yes)&&rising(no)))){
      // Unsigned guard excludes negative counts. At most 1427 full
      // steps fit (6 + 7*n). For zero steps both deltas are zero.
      emit('4181f8');imm(steps);branch(0x77,'replay');
      loopAtom(l,false);loopAtom(r,true);
      emit('3bc1');branch(0x7d,'other-delta');
      function delta(d){
        if(d[0]==='const'){emit('b8');imm(d[2]);emit('410fafc0');}
        else emit('418d40ff410fafc0d1e8'); // n*(n-1)/2, product <= 2034902
      }
      delta(yes);branch(0xeb,'apply-delta');
      mark('other-delta');delta(no);
      // All intermediate mathematical values lie between seed and
      // result. On overflow replay from untouched R8D/R9D for the
      // original first fault. No preemptive Limit on larger counts.
      mark('apply-delta');emit('4103c1');branch(0x70,'replay');ok();
      mark('replay');
    }
    emit('4181f8');imm(10000);branch(0x77,'limit');
    emit('4533d2'); // xor r10d,r10d
    mark('loop');emit('453bd0');branch(0x74,'done');
    emit('4181fa');imm(steps);branch(0x74,'limit');
    function loopAtom(node,right){
      if(node[0]==='param'){
        if(node[2]===0)emit(right?'418bc9':'418bc1');
        else emit(right?'418bca':'418bc2');
      }else{emit(right?'b9':'b8');imm(node[2]);}
    }
    function arithmetic(node){
      loopAtom(node[3][0],false);loopAtom(node[3][1],true);
      emit({add:'03c1',sub:'2bc1',mul:'0fafc1'}[node[0]]);
      branch(0x70,'overflow'); // guard cannot be omitted; arbitrary accumulator
    }
    loopAtom(shape.test[0],false);loopAtom(shape.test[1],true);
    emit('3bc1');branch(shape.compare==='lt'?0x7d:0x75,'step-other');
    if(yes&&no){
      // Choose only the selected addend, before a single checked ADD.
      // The other atom is never evaluated. R9D is a volatile private
      // accumulator; a wrapped intermediate on JO is unobservable
      // because that exact fault terminates the leaf before another
      // step or result. No unchecked operation or fuel is removed.
      loopAtom(yes,true);branch(0xeb,'step-done');
      mark('step-other');loopAtom(no,true);
      mark('step-done');emit('4403c9');branch(0x70,'overflow');
      emit('41ffc2');branch(0xeb,'loop');
    }else{
      // The entire previous checked selected-arm replay is unchanged
      // if either adjustment cannot be normalized exactly.
      arithmetic(shape.yes);branch(0xeb,'step-done');
      mark('step-other');arithmetic(shape.no);
      mark('step-done');emit('448bc841ffc2');branch(0xeb,'loop');
    }
    mark('done');emit('4963c1c3'); // sign extend accumulator, ret
    fault('overflow',0x80000000);fault('limit',0x80000002);
  }else if(shape.kind==='conditional'){
    loadAtom(shape.test[0],false);loadAtom(shape.test[1],true);
    emit('413bc0'); // signed cmp eax,r8d
    branch(shape.compare==='lt'?0x7d:0x75,'else');
    result(shape.yes,'yes-');
    mark('else');result(shape.no,'no-');
  }else result(shape);
  const out=Buffer.from(bytes);
  for(const [at,key]of refs){
    if(!labels.has(key))throw new Error('Missing branch target');
    const delta=labels.get(key)-at-1;
    if(delta<-128||delta>127)throw new Error('Leaf branch range');
    out.writeInt8(delta,at);
  }
  return out;
}
function coff(code){
  // No relocations or imports: closed executable .text plus one external
  // symbol exactly at section start. Nothing else can be linked from here.
  if(code.length<1||code.length>256)throw new Error('Leaf code cap');
  const sym=60+code.length,names=sym+18,out=Buffer.alloc(names+4);
  out.writeUInt16LE(0x8664,0);out.writeUInt16LE(1,2);
  out.writeUInt32LE(sym,8);out.writeUInt32LE(1,12);
  out.write('.text',20);out.writeUInt32LE(code.length,36);
  out.writeUInt32LE(60,40);out.writeUInt32LE(0x60500020,56);
  out.set(code,60);out.write('pairi32',sym);
  out.writeUInt16LE(1,sym+12);out.writeUInt16LE(0x20,sym+14);out[sym+16]=2;
  out.writeUInt32LE(4,names);
  return out;
}
function compilePair(source,target){
  return{type:'Int',object:coff(emitPair(pairIR(source,target)))};
}
module.exports={compilePair};
