'use strict';
const {parse,MAX_BYTES}=require('../../../runelle/pure');
const {encode}=require('./machine');
const {object}=require('./object');

function requireLeaf(ok) { if(!ok) throw Error('Unsupported byte leaf'); }
function compile(source,target) {
  if(arguments.length!==2||target!=='linux-x64') throw Error('Unsupported target');
  return lower(source,false);
}
function compileThree(source,target) {
  if(arguments.length!==2||target!=='linux-x64') throw Error('Unsupported target');
  return lower(source,true);
}
function lower(source,three,numeric=false,budget=false) {
  requireLeaf(typeof source==='string'&&Buffer.byteLength(source)<=8192&&MAX_BYTES===256);
  // No external IR, modules, declarations of effects, or assembler strings.
  const p=parse(source);
  requireLeaf((numeric?!p.hasInput:p.hasInput)&&!p.hasTraits&&!p.hasConstants&&!p.hasGenerics&&!p.hasStrings&&
    p.root.type==='Int'&&p.functions.size<=(numeric&&three?10:8)&&p.data.size<=2);
  const pair=t=>p.data.get(t)?.kind==='struct';
  for(const d of p.data.values()) {
    const fields=[...d.members.values()];
    requireLeaf(d.kind==='struct'?fields.length===2&&fields.every(f=>f.type==='Int'):
      d.kind==='enum'&&fields.length>0&&fields.length<=8&&fields.every(f=>!f.type||pair(f.type)));
  }
  const supported=new Set('input length byte const param construct field if call repeat match eq lt add sub mul'.split(' '));
  if(numeric) {
    const r=p.root;
    requireLeaf(r.kind==='call'&&r.fn===[...p.functions.values()].at(-1)&&
      r.args.length===2&&r.args.every(a=>a.kind==='const'&&a.type==='Int'&&a.value===0)&&
      [...p.data.values()].every(d=>d.kind==='struct'));
    for(const op of ['input','byte','length','match']) supported.delete(op);
    supported.add('div');
  }
  function check(n) {
    requireLeaf(supported.has(n.kind));
    if(n.kind==='length'||n.kind==='byte') requireLeaf(n.args[0].kind==='input');
    else requireLeaf(!(n.args||[]).some(a=>a.type==='Bytes'));
    if(n.kind==='repeat') requireLeaf(n.type==='Int'||pair(n.type));
    if(n.kind==='match') requireLeaf(n.arities.every(a=>a===0||a===1));
    for(const a of n.args||[]) check(a);
  }
  for(const f of p.functions.values()) {
    requireLeaf(!f.requires.length&&!f.ensures.length&&(f.types.length<=2||
      (three&&f.types.length===3&&f.types.every(t=>t==='Int')))&&
      !f.types.includes('Bytes')&&f.body.type!=='Bytes');
    check(f.body);
  }
  check(p.root);
  // Each expression gets fresh local words. No aggregate ever crosses the ABI.
  let next=0,serial=0,visits=0;
  const ops=[],emit=(...op)=>ops.push(op),label=()=>++serial;
  function local(type) {
    const count=pair(type)?2:p.data.has(type)?3:1;
    requireLeaf(next+4*count<=3072);
    return Array.from({length:count},()=>{next+=4;return next-4;});
  }
  function copy(dst,src) {
    requireLeaf(dst.length===src.length);
    dst.forEach((word,i)=>{emit('load',src[i]);emit('store',word);});
  }
  function visit(n,env,depth=0) {
    requireLeaf(depth<=48&&++visits<=256);
    emit('charge');
    const inner=(child,scope=env)=>visit(child,scope,depth+1);
    const a=n.args||[],kind=n.kind;
    if(kind==='param') return env[n.index];
    if(kind==='input') return []; // immutable, implicit snapshot
    const out=local(n.type);
    if(kind==='if') {
      const alt=label(),end=label();
      emit('load',inner(a[0])[0]);emit('false',alt);
      copy(out,inner(a[1]));emit('jmp',end);emit('label',alt);
      copy(out,inner(a[2]));emit('label',end);return out;
    }
    if(kind==='match') {
      const subject=inner(a[0]),end=label();
      n.arities.forEach((arity,i)=>{
        const skip=label();
        emit('load',subject[0]);emit('other',i,skip);
        copy(out,inner(a[i+1],arity?env.concat([subject.slice(1)]):env));
        emit('jmp',end);emit('label',skip);
      });
      emit('jmp','tag');emit('label',end);return out;
    }
    const args=a.map(child=>inner(child));
    const [x,y]=args;
    switch(kind) {
      case 'const':
        if(numeric&&p.root.args.includes(n)) emit('argument',p.root.args.indexOf(n));
        else emit('imm',n.value);
        break;
      case 'length': emit('length');break;
      case 'byte': emit('load',y[0]);emit('read');break;
      case 'field': emit('load',x[n.index]);break;
      case 'call': return inner(n.fn.body,args);
      case 'construct':
        if(pair(n.type)) return [x[0],y[0]];
        emit('imm',n.tag);emit('store',out[0]);
        if(x) copy(out.slice(1),x);
        else {emit('imm',0);emit('store',out[1]);emit('store',out[2]);}
        return out;
      case 'repeat': {
        const i=local('Int'),loop=label(),end=label();
        emit('load',x[0]);emit('count');
        copy(out,y);emit('imm',0);emit('store',i[0]);
        emit('label',loop);emit('load',i[0]);emit('finished',x[0],end);
        // Stage both fields before overwriting state (including permutations).
        const body=inner(n.fn.body,[out,i]),temp=local(n.type);
        copy(temp,body);copy(out,temp);
        emit('inc',i[0]);emit('jmp',loop);emit('label',end);return out;
      }
      default: emit('load',x[0]);emit(kind,y[0]);
    }
    emit('store',out[0]);return out;
  }
  emit('load',visit(p.root,[])[0]);
  if(numeric) {
    let bound=budget==='range'?require('../width/range/bound')(p.root):budget?require('../euclid/bound')(p.root):10001;
    if(budget==='path'&&bound>10000) bound=require('../power/path')(p.root);
    const code=bound<=10000?ops.filter(([op])=>op!=='charge'):ops;
    return {text:encode(code,null,true),ops:code,bound};
  }
  return {object:object(encode(ops)),ops};
}
module.exports={compile,compileThree,helpers:source=>lower(source,true,true),range:source=>lower(source,true,true,'range'),localPair:(source,budget)=>lower(source,false,true,budget)};
