'use strict';

// Private, in-process proof for validated typed modules. No plan input,
// native runner, source loader, or fallback to expression reconstruction.
const { validateModule } = require('../../../ir/validator');

function lowerSlots(mod) {
  validateModule(mod);
  if (mod.functions.length !== 1) throw Error('Slots require one entry function');
  return planFunction(mod.functions[0]);
}

function lowerCalls(mod) { return planModule(mod,0); }
function lowerRepeats(mod) { return planModule(mod,1); }

// Multi-site profiles share one static count across functions and both arms.
// Runtime iterations are still bounded by the validated steps and shared fuel.
function lowerAllocated(mod) {
  const {allocate,maxSites}=require('./repeat-layout');
  return allocate(planModule(mod,maxSites,16));
}
function lowerWindowsAllocated(mod) {
  const {allocate,maxSites}=require('./repeat-layout');
  return allocate(planModule(mod,maxSites,16),true);
}
function compileWindowsAllocated(mod,target) {
  if (target !== 'windows-x64') throw Error('Unsupported slots target');
  return encodeAllocated(lowerWindowsAllocated(mod),true);
}
function compileDarwinAllocated(mod,target) {
  if (target !== 'darwin-x64') throw Error('Unsupported slots target');
  return encodeAllocated(lowerAllocated(mod),false);
}
function compileAllocated(mod,target) {
  if (target !== 'linux-x64') throw Error('Unsupported slots target');
  return encodeAllocated(lowerAllocated(mod),false);
}
function encodeAllocated({frames,sites},windows) {
  const labels=sites.map(()=>({loop:Symbol(),exit:Symbol()}));
  return encode(frames,windows,windows,labels);
}

function lowerFourSites(mod) { return planModule(mod,4,16); }
function compileFourSites(mod,target) {
  if (target !== 'linux-x64') throw Error('Unsupported slots target');
  return encode(lowerFourSites(mod).frames);
}

function lowerRepeatPair(mod) { return planModule(mod,2); }

// Separate Linux and Wasm opt-in for two sites and wide arguments.
function lowerWidePair(mod) { return planModule(mod,2,16); }
function compileWidePair(mod,target) {
  if (target !== 'linux-x64') throw Error('Unsupported slots target');
  return encode(lowerWidePair(mod).frames);
}

function lowerWideCalls(mod) { return planModule(mod,1,16); }

function compileWideCalls(mod,target) {
  if (target !== 'linux-x64') throw Error('Unsupported slots target');
  return encode(lowerWideCalls(mod).frames);
}

function planModule(mod,maxRepeats,maxParams=8) {
  validateModule(mod); // checks every target, parameter, result and lexical use
  if (mod.functions.length > 8 || mod.entry !== mod.functions.length-1)
    throw Error('Calls require at most eight functions with entry last');
  const sites = { remaining:maxRepeats };
  const frames = mod.functions.map((fn,index) => {
    if (fn.params.length > maxParams) throw Error('Calls parameter limit');
    const budget = maxRepeats>=2 || index===mod.entry ? sites : null;
    return { params:fn.params.map(p=>p.type), ...planFunction(fn,budget) };
  });
  return { entry:mod.entry,frames };
}

function planFunction(fn,sites=null) {
  const slots = [];
  let count = 0;
  function block(body, outer, depth) {
    if (depth > 4) throw Error('Slots branch depth');
    const scope = new Map(outer);
    function read(id) {
      if (!scope.has(id)) throw Error('Unbound slot');
      return scope.get(id);
    }
    const steps = [];
    for (const ins of body.instructions) {
      if (++count > 64) throw Error('Slots instruction limit');
      const { op, cost } = ins;
      if (op === 'charge') {
        steps.push({ op,cost });
        continue;
      }
      const step = { op,cost };
      switch (op) {
        case 'repeat':
          if (!sites || sites.remaining===0) throw Error('Unsupported slots instruction: repeat');
          sites.remaining--;
          step.count = read(ins.count);
          step.seed = read(ins.seed);
          step.callee = ins.callee; // validator proves (T, Int) -> T
          break;
        case 'param': step.param = ins.index; break;
        case 'call':
          step.callee = ins.callee;
          step.args = ins.args.map(read); // already evaluated SSA words
          break;
        case 'const': step.value = ins.value; break;
        case 'copy': step.left = read(ins.src); break;
        case 'not': step.left = read(ins.operand); break;
        case 'add': case 'sub': case 'mul': case 'div': case 'eq': case 'lt':
          step.left = read(ins.lhs);
          step.right = read(ins.rhs);
          break;
        case 'if':
          step.left = read(ins.cond);
          step.yes = block(ins.then,scope,depth+1);
          step.no = block(ins.else,scope,depth+1);
          break;
        default: throw Error('Unsupported slots instruction');
      }
      // Even a copy owns a fresh immutable value. Neither arm sees the
      // other's definitions or the destination of the pending if.
      if (slots.length >= 32) throw Error('Slots value limit');
      step.out = slots.length;
      slots.push({ id:ins.id,type:ins.type });
      scope.set(ins.id,step.out);
      steps.push(step);
    }
    return { steps,result:read(body.terminator.value) };
  }
  const body = block(fn.body,new Map(),0);
  return { type:fn.returnType,slots,body };
}

// Private Linux SysV entry: uint32 budget in edi, signed outcome in rax,
// remaining fuel in rdx. Normal i32 values sign extend. Faults are positive
// 0x80000000..2. No external calls or executable mappings.
function compileSlots(mod,target) {
  if (target !== 'linux-x64') throw Error('Unsupported slots target');
  return encode([lowerSlots(mod)]);
}

function compileCalls(mod,target) {
  if (target !== 'linux-x64') throw Error('Unsupported slots target');
  return encode(lowerCalls(mod).frames);
}

function compileRepeats(mod,target) {
  if (target !== 'linux-x64') throw Error('Unsupported slots target');
  return encode(lowerRepeats(mod).frames);
}

function compileRepeatPair(mod,target) {
  if (target !== 'linux-x64') throw Error('Unsupported slots target');
  return encode(lowerRepeatPair(mod).frames);
}

function compileDarwinFour(mod,target) {
  if (target !== 'darwin-x64') throw Error('Unsupported slots target');
  return encode(lowerFourSites(mod).frames);
}

function compileWindowsFour(mod,target) {
  if (target !== 'windows-x64') throw Error('Unsupported slots target');
  return encode(lowerFourSites(mod).frames,true,true);
}

function compileDarwinWidePair(mod,target) {
  if (target !== 'darwin-x64') throw Error('Unsupported slots target');
  return encode(lowerWidePair(mod).frames);
}

function compileDarwinPair(mod,target) {
  if (target !== 'darwin-x64') throw Error('Unsupported slots target');
  return encode(lowerRepeatPair(mod).frames);
}

function compileWindowsWidePair(mod,target) {
  if (target !== 'windows-x64') throw Error('Unsupported slots target');
  return encode(lowerWidePair(mod).frames,true,true);
}

function compileWindowsPair(mod,target) {
  if (target !== 'windows-x64') throw Error('Unsupported slots target');
  return encode(lowerRepeatPair(mod).frames,true);
}

function compileWindows(mod,target) {
  if (target !== 'windows-x64') throw Error('Unsupported slots target');
  return encode(lowerRepeats(mod).frames,true);
}

function encode(frames,windows=false,wide=false,labelsBySite=null) {
  const plan = frames.at(-1);
  const multi = frames.length > 1;
  const bytes = [], fixups = [], labels = new Map();
  const emit = hex => bytes.push(...Buffer.from(hex,'hex'));
  const word = n => bytes.push(n&255,n>>>8&255,n>>>16&255,n>>>24);
  let frameId;
  const key = name => windows && typeof name==='string' ? frameId+':'+name : name;
  function branch(op,name) {
    emit(op);
    fixups.push([bytes.length,key(name)]);
    word(0);
  }
  const mark = name => labels.set(key(name),bytes.length);
  function access(op,slot) {
    if (!Number.isInteger(slot) || slot<0 || slot>=32) throw Error('Bad slot');
    emit(op);
    bytes.push((-4*(slot+1))&255);
  }
  const win = windows && require('./win64').backend({wide,emit,word,branch,mark,access,
    offset:()=>bytes.length,byte:v=>bytes.push(v)});
  function block({ steps,result }) {
    for (const s of steps) {
      if (s.cost) {
        if (windows) emit('41'); // r11d instead of edi (different ModRM below)
        if (s.cost <= 127) { emit(windows?'83eb':'83ef'); bytes.push(s.cost); }
        else { emit(windows?'81eb':'81ef'); word(s.cost); }
        branch('0f82','limit'); // unsigned borrow, before evaluation
      }
      if (s.op === 'charge') continue;
      if (s.op === 'const') { emit('b8'); word(s.value); }
      else if (s.op === 'param') {
        const offset = (windows?48:16)+8*s.param;
        if (offset <= 127) { emit('8b45'); bytes.push(offset); }
        else { emit('8b85'); word(offset); } // disp32 for Linux parameters 14,15
      } else if (windows && s.op === 'repeat') {
        win.repeat(s,labelsBySite?.[s.site]);
      } else if (windows && s.op === 'call') {
        win.call(s);
      } else if (s.op === 'repeat') {
        // Unsigned range check rejects negative counts too. Bad count
        // retains remaining fuel, unlike a failed instruction charge.
        const {loop,exit}=labelsBySite ? labelsBySite[s.site] : {loop:Symbol(),exit:Symbol()};
        access('8b4d',s.count);
        emit('81f9'); word(10000); branch('0f87','badCount');
        access('8b45',s.seed);
        emit('6a0050'); // index, accumulator double as outgoing arguments
        mark(loop);
        access('8b4d',s.count);
        emit('394c2408'); branch('0f83',exit); // index >= count
        branch('e8',s.callee); branch('0f82','done');
        emit('890424ff442408'); // store result, increment bounded index
        branch('e9',loop);
        mark(exit);
        emit('584883c408'); // pop accumulator, discard index
      } else if (s.op === 'call') {
        // Keep rsp aligned before call. Push copies in reverse so param 0
        // is always at rbp+16. No operand expression is re-evaluated.
        const n = s.args.length;
        if (n % 2) emit('6a00');
        for (let i=n-1; i>=0; i--) { access('8b45',s.args[i]); emit('50'); }
        branch('e8',s.callee);
        branch('0f82','done'); // carry propagates a fault before cleanup
        const cleanup = 8*(n+n%2);
        // ADD imm8 sign-extends. Both 15 (padded) and 16 need +128.
        if (cleanup > 127) { emit('4881c4'); word(cleanup); }
        else if (cleanup) { emit('4883c4'); bytes.push(cleanup); }
      } else {
        access('8b45',s.left);
        if (s.op === 'if') {
          const alt = Symbol(), end = Symbol();
          emit('85c0'); branch('0f84',alt);
          block(s.yes); branch('e9',end);
          mark(alt); block(s.no); mark(end);
        } else if (s.op === 'not') emit('83f001');
        else if (s.op !== 'copy') {
          access('8b4d',s.right);
          if (s.op === 'div') {
            const safe = Symbol();
            emit('85c9'); branch('0f84','division');
            emit('83f9ff'); branch('0f85',safe);
            emit('3d00000080'); branch('0f84','overflow');
            mark(safe); emit('99f7f9');
          } else if (s.op === 'lt' || s.op === 'eq') {
            emit('39c8');
            emit(s.op === 'lt' ? '0f9cc0' : '0f94c0');
            emit('0fb6c0');
          } else {
            emit({ add:'01c8',sub:'29c8',mul:'0fafc1' }[s.op]);
            branch('0f80','overflow');
          }
        }
      }
      access('8945',s.out);
    }
    access('8b45',result);
  }
  if (windows) {
    for (const id of [frames.length-1,...frames.slice(0,-1).keys()]) {
      frameId = id;
      win.frame(id,frames[id],id===frames.length-1,block);
    }
  } else {
    emit('554889e54881ec80000000'); // push rbp; mov rbp,rsp; sub rsp,128
    emit('81ff10270000'); branch('0f87','limit');
    block(plan.body);
    emit('4898'); branch('e9','done');
    mark('overflow'); emit('b800000080'); branch('e9','done');
    mark('division'); emit('b801000080'); branch('e9','done');
    mark('limit'); emit('31ff'); mark('badCount'); emit('b802000080');
    mark('done');
    // Private faults return with carry set, unwinding one frame per ret.
    // Carry at the outer SysV return is ignored. edi shares fuel across calls.
    if (multi) emit('f9');
    emit('89fac9c3'); // mov edx,edi; leave; ret
    for (let id=0; id<frames.length-1; id++) {
      mark(id);
      emit('554889e54881ec80000000');
      block(frames[id].body);
      emit('f8c9c3'); // clc; leave; ret
    }
  }
  const text = Buffer.from(bytes);
  for (const [at,label] of fixups) {
    if (!labels.has(label)) throw Error('Missing slot label');
    text.writeInt32LE(labels.get(label)-at-4,at);
  }
  if (windows) return {type:plan.type,object:win.coff(text)};
  return { type:plan.type,text };
}

module.exports = { lowerWindowsAllocated,compileWindowsAllocated,compileDarwinAllocated, lowerAllocated,compileAllocated, compileDarwinFour,compileWindowsFour, lowerFourSites,compileFourSites, compileDarwinWidePair, compileWindowsWidePair, lowerWidePair,compileWidePair, lowerWideCalls,compileWideCalls,lowerSlots,compileSlots,lowerCalls,compileCalls,lowerRepeats,lowerRepeatPair,compileRepeats,compileRepeatPair,compileDarwinPair,compileWindows,compileWindowsPair };
