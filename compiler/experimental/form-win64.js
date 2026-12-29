'use strict';

// Private, closed Forms1 leaf. No calls, imports, pointers or stack adjustment.
// The only dynamic input is a budget in ECX (trusted caller, 0..10000).
const {layout}=require('./form-layout');

function compileProjection(source,wire,target) {
  if (target!=='windows-x64') throw Error('Unsupported target');
  const {plan}=layout(source,wire); // canonical verification, source and AST layout binding
  const [version,defs,fns]=JSON.parse(wire);
  const [,rows]=JSON.parse(plan);
  function requireShape(ok) { if(!ok) throw Error('Unsupported Win64 projection'); }
  requireShape(version==='Forms1' && defs.length===1 && fns.length===1);
  const [[name,fields]]=rows,[[params,type,root]]=fns;
  requireShape(!params.length && root[0]==='field' && root[2][0]===name);
  const index=root[2][1],ctor=root[3][0];
  requireShape(ctor[0]==='construct' && ctor[1]===name && fields.length>=1 && fields.length<=4);
  requireShape(fields[index]?.[1]===type && fields.length===ctor[3].length);
  // Check even the tail after a statically faulting field.
  for(const [i,[op,t,,args]] of ctor[3].entries()){
    requireShape(fields[i][1]===t && fields[i][2]===4*i);
    requireShape(op==='const' || (t==='Int' && ['add','sub','mul','div'].includes(op) &&
      args.length===2 && args.every(a=>a[0]==='const' && a[1]==='Int')));
  }

  const bytes=[];
  const emit=hex=>bytes.push(...Buffer.from(hex,'hex'));
  const imm=n=>bytes.push(n&255,n>>>8&255,n>>>16&255,n>>>24);
  const eax=n=>{emit('b8');imm(n);};
  // Low 32 bits hold the value. Above it: spent (16), fault (16).
  // Fault payload is zero, including when a later field fails.
  const fault=tag=>{eax(tag*65536+spent);emit('48c1e020c3');};
  let spent=2; // projection and constructor
  emit('33c0');
  for(let i=0;i<4;i++){emit('894424');bytes.push(8+4*i);}
  for(const [i,[op,,value,args]] of ctor[3].entries()){
    // All operands here are total literals. Exhaustion before the field
    // completes consumes exactly the available budget and cannot do work
    // with a higher-priority fault.
    spent+=1+args.length;
    emit('83f9');bytes.push(spent);emit('730c'); // jae past Limit
    eax(3<<16);emit('03c148c1e020c3');
    if(op==='const') eax(value);
    else {
      const a=args[0][2],b=args[1][2];
      if(op==='div' && (b===0 || (a===-2147483648 && b===-1))){
        fault(b===0?2:1);
        return {type,object:coff(bytes)};
      }
      eax(a);emit('41b8');imm(b);
      if(op==='div') emit('9941f7f8'); // cdq; idiv r8d
      else {
        emit({add:'4103c0',sub:'412bc0',mul:'410fafc0'}[op]);
        emit('710a');fault(1); // jno past Overflow
      }
    }
    emit('894424');bytes.push(8+fields[i][2]);
  }
  // 16 bytes of aligned home space for the completed form. Compose
  // the result in the following eight bytes. Final eight stay untouched.
  emit('8b4424');bytes.push(8+fields[index][2]);
  emit('89442418c744241c');imm(spent);emit('488b442418c3');
  return {type,object:coff(bytes)};
}

function coff(bytes) {
  if(bytes.length<1 || bytes.length>256)throw Error('Win64 projection size');
  const sym=60+bytes.length,out=Buffer.alloc(sym+22);
  out.writeUInt16LE(0x8664,0);out.writeUInt16LE(1,2);
  out.writeUInt32LE(sym,8);out.writeUInt32LE(1,12);
  out.write('.text',20);out.writeUInt32LE(bytes.length,36);
  out.writeUInt32LE(60,40);out.writeUInt32LE(0x60500020,56);
  out.set(bytes,60);out.write('formleaf',sym);
  out.writeUInt16LE(1,sym+12);out.writeUInt16LE(0x20,sym+14);
  out[sym+16]=2;out.writeUInt32LE(4,sym+18);
  return out;
}
module.exports={compileProjection};
