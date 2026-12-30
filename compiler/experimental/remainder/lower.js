'use strict';
const previous=require('../accumulator/lower');
const {isDeepStrictEqual:same}=require('node:util');

// Private pair only. Verify through the old encoder before inspecting IR.
// Recognize a pure two-argument remainder function by its typed body.
module.exports=function remainderLoop(ir) {
  const slow=previous(ir);
  const [op,,id,inputs]=ir.at(-2)[2];
  if(op!=='repeat'||inputs.some(t=>t[0]!=='param')||inputs[0][2]===inputs[1][2]) return slow;
  const [kind,,fn,args]=ir[id][2];
  if(kind!=='call') return slow;
  const p=i=>['param','Int',i,[]];
  const bin=(name,a,b)=>[name,'Int',null,[a,b]];
  if(!same(ir[fn],[['Int','Int'],'Int',bin('sub',p(0),bin('mul',bin('div',p(0),p(1)),p(1)))])) return slow;
  // Left-associated checked arithmetic with atomic right operands.
  const atom=t=>t[0]==='const'||t[0]==='param';
  function price([op,,,terms]) {
    if(op==='const'||op==='param') return 1;
    if(!['add','sub','mul'].includes(op)||!atom(terms[1])) return Infinity;
    return 2+price(terms[0]);
  }
  const cost=1+price(args[0])+price(args[1])+7; // call, eager args, helper
  if(!Number.isFinite(cost)) return slow;
  const bytes=[],labels=new Map(),refs=[];
  const emit=hex=>bytes.push(...Buffer.from(hex,'hex'));
  const word=x=>bytes.push(x&255,x>>>8&255,x>>>16&255,x>>>24);
  const mark=label=>labels.set(label,bytes.length);
  function jump(code,label) {emit(code);refs.push([bytes.length,label]);word(0);}
  function load([op,,v],rhs) {
    if(op==='const') {emit(rhs?'b9':'b8');word(v);}
    else if(v===0) emit(rhs?'89f1':'89f0'); // state in esi
    else emit(rhs?'4489c1':'4489c0'); // index in r8d
  }
  function evaluate(t) {
    if(atom(t)) return load(t,false);
    evaluate(t[3][0]);load(t[3][1],true);
    emit({add:'01c8',sub:'29c8',mul:'0fafc1'}[t[0]]);jump('0f80','overflow');
  }
  const swapped=inputs[0][2]===1;
  emit(swapped?'81fe':'81ff');word(Math.floor(9994/cost));
  jump('0f87','original'); // unsigned, includes negatives, before any changes
  if(swapped) emit('87fe');
  emit('85ff');jump('0f84','done');
  emit('4531c0');mark('step');
  evaluate(args[0]);emit('4189c1'); // save numerator in r9d
  evaluate(args[1]);emit('89c14489c8');
  emit('85c9');jump('0f84','division');
  emit('83f9ff');jump('0f85','divide');
  emit('3d00000080');jump('0f84','overflow');
  mark('divide');
  // Truncated quotient times divisor is between zero and dividend.
  // EDX is exactly the difference, with neither intermediate overflowing.
  emit('99f7f989d6'); // cdq; idiv ecx; mov esi,edx
  emit('41ffc04139f8');jump('0f82','step');
  mark('done');emit('4863c6c3');
  mark('overflow');emit('b800000080c3');
  mark('division');emit('b801000080c3');
  mark('original');
  const code=Buffer.from(bytes);
  for(const [at,key] of refs) {
    if(!labels.has(key)) throw Error('Invalid loop reference');
    code.writeInt32LE(labels.get(key)-at-4,at);
  }
  return Buffer.concat([code,slow]);
};
