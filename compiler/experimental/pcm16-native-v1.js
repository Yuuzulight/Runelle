'use strict';

const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {createHash} = require('node:crypto');
const {lower,verify} = require('./bytes-ir-v1');
const hash = data => createHash('sha256').update(data).digest('hex');

function identifyPCM(wire) {
  verify(wire);
  if (hash(wire)!=='ba939c94634cb25f5bb167245b3e40a93a795c0deca756adda836aa73afcfd07')
    throw Error('Unexpected PCM IR');
}

function compilePCM() {
  const bytes = readFileSync(join(__dirname,'silent-pcm16-v1.runelle'));
  if (hash(bytes)!=='b7c8f4bbe33a7fb0a7433fb669124b25a94cd8e0b318463a597afa9c32095871') throw Error('Unexpected PCM source');
  const source = bytes.toString('utf8');
  const wire = lower(source);
  identifyPCM(wire);
  return {source,wire,text:emit(JSON.parse(wire)[1],true)};
}

// The reusable subset never enters the pinned PCM specializations, even
// for an unsupported operation in an unused function or unselected arm.
function expressionText(wire,group=true) {
  verify(wire);
  const functions = JSON.parse(wire)[1];
  const allowed = new Set(['const','param','input','length','byte','call',
    'if','lt','eq','add','sub','mul','div','repeat']);
  function check([op,,,args]) {
    if (!allowed.has(op)) throw Error('Unsupported Bytes operation: '+op);
    args.forEach(check);
  }
  for (const [,,body] of functions) check(body);
  return emit(functions,false,group);
}

function emit(functions,pcm,group=false) {
  const code = [], labels = new Map(), jumps = [];
  function put(...xs) {
    // Backwards-only calls can still expand exponentially when inlined.
    if (code.length+xs.length>65536) throw Error('Bytes text limit');
    code.push(...xs);
  }
  const word = n=>put(n&255,n>>>8&255,n>>>16&255,n>>>24);
  const label = key=>labels.set(key,code.length);
  function branch(key,condition) {
    if (condition===undefined) put(0xe9);
    else put(0x0f,condition);
    jumps.push([code.length,key]);
    word(0);
  }
  // Inline every call. Slots are 4-byte spills in the SysV leaf red zone.
  function slot(i) {
    if (!Number.isInteger(i) || i<0 || i>=32) throw Error('Invalid Bytes spill');
    return 256-4*(i+1);
  }
  const save = i=>put(0x89,0x44,0x24,slot(i));
  const load = i=>put(0x8b,0x44,0x24,slot(i));
  const constant = n=>{ put(0xb8); word(n); };
  // Delay accounting only across infallible straight-line work. Flush
  // before every fault, payload read, control edge and successful return.
  let pending=0;
  function charge() {
    if (!pending) return;
    if (pending<=127) put(0x83,0xc2,pending);
    else { put(0x81,0xc2); word(pending); }
    pending=0;
    put(0x81,0xfa); word(10000); branch('exhausted',0x87);
  }
  function visit([op,,k,args],base,d) {
    if (group) {
      if (++pending>10000) charge();
    } else {
      put(0x81,0xfa); word(10000); branch('limit',0x83); put(0xff,0xc2);
    }
    const child = (i,depth=d)=>visit(args[i],base,depth);
    switch(op) {
      case 'input': return;
      case 'const': return constant(k);
      case 'param': return load(base+k);
      case 'length': child(0); put(0x8b,0x47,4); return;
      case 'byte':
        child(0); child(1); charge();
        put(0x85,0xc0); branch('bounds',0x88);
        put(0x3b,0x47,4); branch('bounds',0x8d);
        put(0x0f,0xb6,0x44,0x07,8,0x41,0xff,0xc0); return;
      case 'call':
        args.forEach((_,i)=>{ child(i,d+i); save(d+i); });
        return visit(functions[k][2],d,d+args.length);
      case 'if': {
        const no=Symbol(), end=Symbol();
        child(0); charge(); put(0x85,0xc0); branch(no,0x84);
        child(1); charge(); branch(end); label(no); child(2); charge(); label(end); return;
      }
      case 'repeat': {
        const loop=Symbol(), end=Symbol();
        child(0); save(d); child(1,d+1); save(d+1); charge();
        // The seed can fault before an invalid count. One unsigned
        // comparison rejects negatives and counts above 10000. Only
        // pinned PCM has a statically proven count in 0..128.
        if (!pcm) {
          put(0x81,0x7c,0x24,slot(d)); word(10000); branch('limit',0x87);
        }
        constant(0); save(d+2); label(loop);
        load(d+2); put(0x3b,0x44,0x24,slot(d)); branch(end,0x8d);
        visit(functions[k][2],d+1,d+3); charge(); save(d+1);
        put(0xff,0x44,0x24,slot(d+2)); branch(loop);
        label(end); load(d+1); return;
      }
    }
    child(0); save(d); child(1,d+1); charge();
    put(0x8b,0x4c,0x24,slot(d)); // ECX = left, EAX = right
    switch(op) {
      case 'lt': case 'eq':
        put(0x39,0xc1,0x0f,op==='lt'?0x9c:0x94,0xc0,0x0f,0xb6,0xc0);
        return;
      case 'div': {
        if (pcm) { // pinned nonnegative length divided by literal 2
          put(0xd1,0xe9,0x89,0xc8); return;
        }
        // Both operands have completed. Guard both IDIV traps before
        // borrowing EDX for the sign extension and resulting remainder.
        const safe = Symbol();
        put(0x91); // xchg eax,ecx (dividend, divisor)
        put(0x85,0xc9); branch('division',0x84);
        put(0x3d); word(0x80000000); branch(safe,0x85);
        put(0x83,0xf9,0xff); branch('overflow',0x84);
        label(safe);
        put(0x41,0x89,0xd1,0x99,0xf7,0xf9,0x44,0x89,0xca); // save fuel in R9D, cdq, idiv ecx, restore
        return;
      }
      case 'add': put(0x01,0xc1); break;
      case 'sub': put(0x29,0xc1); break;
      case 'mul': put(0x0f,0xaf,0xc8); break;
      default: throw Error('Unsupported Bytes operation');
    }
    branch('overflow',0x80); put(0x89,0xc8);
  }
  put(0x31,0xd2,0x45,0x31,0xc0);
  visit(functions.at(-1)[2],0,0); charge();
  if (!pcm) put(0x48,0x98); // cdqe only on success, faults stay positive
  label('done'); put(0x49,0xc1,0xe0,32,0x4c,0x09,0xc2,0xc3);
  for (const [name,id] of [['bounds',3],['overflow',0],['limit',2]]) {
    label(name); constant(0x80000000+id); branch('done');
  }
  if (jumps.some(([,key])=>key==='division')) {
    label('division'); constant(0x80000001); branch('done');
  }
  if (group) {
    // Out-of-fuel within a group consumes exactly the remaining visits.
    // An invalid repeat count uses the distinct, unclamped Limit exit.
    label('exhausted'); put(0xba); word(10000); branch('limit');
  }
  const text = Buffer.from(code);
  for (const [at,key] of jumps) {
    if (!labels.has(key)) throw Error('Unknown Bytes branch');
    text.writeInt32LE(labels.get(key)-at-4,at);
  }
  return text;
}
module.exports = {compilePCM,identifyPCM,expressionText};
