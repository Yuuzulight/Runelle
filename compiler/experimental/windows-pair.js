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
  const [kind,,stepId,terms]=ir[id][2];
  // Only one function for direct arithmetic. Division by a positive
  // power of two has exactly the signed truncation semantics of idiv.
  if(ir.length===2&&['add','sub','mul','div'].includes(kind)&&terms.every(param))
    return{kind,left:terms[0][2],right:terms[1][2]};
  if(ir.length===2&&kind==='div'&&param(terms[0])&&terms[1][0]==='const'){
    const d=terms[1][2];
    if(d>0&&(d&(d-1))===0)return{kind:'power2',left:terms[0][2],divisor:d};
  }
  // Exactly the terminal sum shape qualified in Linux #116: count and
  // seed are distinct formals, and the step adds accumulator and index.
  if(ir.length===3&&kind==='repeat'&&stepId===0&&terms.every(param)&&terms[0][2]!==terms[1][2]){
    const [step,,,xs]=ir[stepId][2];
    if(step==='add'&&xs.every(param)&&xs[0][2]!==xs[1][2])return{kind:'sum',count:terms[0][2],seed:terms[1][2]};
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
  }else if(shape.kind==='power2'){
    fromEax(shape.left);const d=shape.divisor;
    if(d!==1){
      emit('85c0');
      if(d-1<=127){emit('8d50');bytes.push(d-1);}
      else{emit('8d90');imm(d-1);}
      emit('0f48c2'); // cmovs eax,edx; negative input only
      if(d===2)emit('d1f8');else{emit('c1f8');bytes.push(31-Math.clz32(d));}
    }
    ok();
  }else{
    // A fixed six-node root/body expression cannot exhaust 10000 fuel.
    // The right parameter is captured before CDQ overwrites EDX.
    fromEax(shape.left);fromR8(shape.right);
    if(shape.kind==='div'){
      emit('4585c0');branch(0x74,'division');
      emit('4183f8ff');branch(0x75,'divide');
      emit('3d');imm(0x80000000);branch(0x74,'overflow');
      mark('divide');emit('9941f7f8');
    }else{
      emit({add:'4103c0',sub:'412bc0',mul:'410fafc0'}[shape.kind]);
      branch(0x70,'overflow');
    }
    ok();fault('overflow',0x80000000);
    if(shape.kind==='div')fault('division',0x80000001);
  }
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
