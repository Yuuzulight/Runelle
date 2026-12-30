'use strict';
const { profile } = require('../float32-native-trees/verify');
const { tokenizePure } = require('../../runelle/strings');
const { resolve } = require('../float32-source');

// Three header bytes followed by five bytes per postorder call.
// Operation 0 selects mul-add and 2 selects add-add. Both use +0 for bias.
function lower(source) {
  const {fn,tokens} = profile(source);
  const params = new Map(), stack = [], bytes = [];
  const start = tokens.findIndex(t=>t.word==='{');
  for (let i=0;i<start;i++)
    if (tokens[i+1].word===':') params.set(tokens[i].word,params.size);
  for (const t of tokens.slice(start+2,-1)) {
    if (t.word==='(' || t.word===',') continue;
    if (t.word!==')') {
      stack.push(params.get(t.word) ?? t);
      continue;
    }
    const b=stack.pop(), a=stack.pop(), op=stack.pop();
    const slot=fn.arity+bytes.length/5;
    bytes.push(op.word==='mul'?0:2,a,b,op.line&255,op.line>>>8);
    stack.push(slot);
  }
  const plan=Buffer.from([fn.arity,bytes.length/5,stack[0],...bytes]);
  verify(source,plan);
  return plan;
}

// Recursive source walk independent of the stack reducer.
function verify(source,plan) {
  function check(ok) { if (!ok) throw Error('TreePlanMismatch'); }
  check(typeof source==='string' && Buffer.byteLength(source)<=8192);
  const {arity}=resolve(source);
  check(Buffer.isBuffer(plan) && plan[0]===arity && plan[1]<=62 && plan.length===3+5*plan[1]);
  const {tokens}=tokenizePure(source);
  const start=tokens.findIndex(t=>t.word==='(')+1;
  const names=Array.from({length:arity},(_,i)=>tokens[start+4*i].word);
  let p=tokens.findIndex(t=>t.word==='{')+2, i=0;
  function read() {
    const {word,line}=tokens[p++];
    const leaf=names.indexOf(word);
    if (leaf>=0) return leaf;
    check((word==='add'||word==='mul') && tokens[p++].word==='(');
    const left=read();
    check(tokens[p++].word===',');
    const right=read();
    check(tokens[p++].word===')');
    const pos=3+5*i;
    check(i<plan[1] && plan[pos]===(word==='add'?2:0));
    check(plan[pos+1]===left && plan[pos+2]===right && plan.readUInt16LE(pos+3)===line);
    return arity+i++;
  }
  check(read()===plan[2] && i===plan[1] && p===tokens.length-1);
}
module.exports={lower,verify};
