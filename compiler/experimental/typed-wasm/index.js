'use strict';
// Direct MVP binary generation. No external assembler, memory, imports,
// mutable globals, tables, indirect calls or host callbacks.
const {lowerRepeats,lowerRepeatPair}=require('../typed-slots');
const {lower}=require('../../scalar');
const {fromScalarIR,MAX_FUEL,MAX_REPEAT,INT32_MAX}=require('../../../ir/schema');
const {optimizeModule}=require('../../../ir/optimizer');
const targetName='wasm32-unknown-unknown';

function leb(value,signed=false) {
  const out=[];
  let v=BigInt(value);
  for(;;) {
    const low=Number(v&127n);
    v>>=7n;
    if((v===0n && (!signed || !(low&64))) || (signed && v===-1n && (low&64)))
      return [...out,low];
    out.push(low|128);
  }
}
const sized=data=>[...leb(data.length),...data];
const section=(id,rows)=>[id,...sized([...leb(rows.length),...rows.flat()])];
const signature=n=>[0x60,n,...Array(n).fill(0x7f),1,0x7e];
const exported=(name,id)=>[...sized([...Buffer.from(name)]),0,id];
const tag={Overflow:2147483648,Division:2147483649,Limit:2147483650};

function body(frame,entry) {
  // Local 0 holds remaining fuel. Parameters precede immutable SSA locals.
  const base=1+frame.params.length, acc=base+frame.slots.length;
  const index=acc+1, wide=index+1;
  const bytes=[2,frame.slots.length+2,0x7f,1,0x7e];
  const emit=(...ops)=>bytes.push(...ops);
  const i32=n=>emit(0x41,...leb(n,true));
  const i64=n=>emit(0x42,...leb(n,true));
  const get=id=>emit(0x20,id);
  const set=id=>emit(0x21,id);
  const slot=id=>get(base+id);
  // Packed i64 = (signed result or positive fault word << 16) | fuel.
  function pack() {
    i64(16); emit(0x86); get(0); emit(0xad,0x84);
  }
  function guard(fault,exhaust=false) {
    emit(0x04,0x40);
    if(exhaust){i32(0);set(0);}
    i64(tag[fault]);pack();emit(0x0f,0x0b);
  }
  function call(callee) {
    emit(0x10,callee,0x22,wide);
    i64(16); emit(0x87); i64(INT32_MAX); emit(0x55); // signed greater
    emit(0x04,0x40);get(wide);emit(0x0f,0x0b); // propagate fault unmodified
    get(wide);emit(0xa7);i32(65535);emit(0x71);set(0);
    get(wide);i64(16);emit(0x87,0xa7);
  }
  function checked(s) {
    if(s.op==='div'){slot(s.right);emit(0x45);guard('Division');}
    // Two signed i32 operands fit in i64 for all four operations. This
    // also makes INT_MIN / -1 representable before the overflow check.
    slot(s.left);emit(0xac);slot(s.right);emit(0xac);
    emit({add:0x7c,sub:0x7d,mul:0x7e,div:0x7f}[s.op]);
    emit(0x22,wide,0xa7,0xac);get(wide);emit(0x52); // round-trip mismatch
    guard('Overflow');get(wide);emit(0xa7);
  }
  // Each site resets both scratch locals. Earlier results already occupy
  // distinct SSA locals. A step call receives its own locals, even when
  // that step invokes a second repeat with the same local indices.
  function repeat(s) {
    slot(s.count);i32(MAX_REPEAT);emit(0x4b);guard('Limit'); // unsigned
    slot(s.seed);set(acc);i32(0);set(index);
    emit(0x02,0x40,0x03,0x40); // block, loop
    get(index);slot(s.count);emit(0x4f,0x0d,1);
    get(0);get(acc);get(index);call(s.callee);set(acc);
    get(index);i32(1);emit(0x6a);set(index);
    emit(0x0c,0,0x0b,0x0b);get(acc);
  }
  function block({steps,result}) {
    for(const s of steps) {
      if(s.cost){
        get(0);i32(s.cost);emit(0x49);guard('Limit',true);
        get(0);i32(s.cost);emit(0x6b);set(0);
      }
      switch(s.op) {
        case 'charge':continue;
        case 'const':i32(s.value);break;
        case 'param':get(s.param+1);break;
        case 'copy':slot(s.left);break;
        case 'not':slot(s.left);emit(0x45);break;
        case 'eq':case 'lt':slot(s.left);slot(s.right);emit(s.op==='eq'?0x46:0x48);break;
        case 'if':
          slot(s.left);emit(0x04,0x7f);block(s.yes);emit(0x05);block(s.no);emit(0x0b);
          break;
        case 'add':case 'sub':case 'mul':case 'div':checked(s);break;
        case 'call':get(0);s.args.forEach(slot);call(s.callee);break;
        case 'repeat':repeat(s);break;
        default:throw Error('Unsupported Wasm instruction');
      }
      set(base+s.out);
    }
    slot(result);
  }
  if(entry){get(0);i32(MAX_FUEL);emit(0x4b);guard('Limit',true);}
  block(frame.body);emit(0xac);pack();emit(0x0b);
  return sized(bytes);
}

function encode({entry,frames},selected) {
  const types=frames.map(f=>signature(f.params.length+1));
  const functions=frames.map((_,i)=>[i]);
  const bodies=frames.map((f,i)=>body(f,i===entry));
  const wrapper=frames.length;
  types.push(signature(0));functions.push([wrapper]);
  bodies.push(sized([0,0x41,...leb(MAX_FUEL,true),0x10,entry,0x42,16,0x87,0x0b]));
  const exports=selected===undefined ? [exported('execute',wrapper),exported('observe',entry)] :
    [exported('selected',selected)];
  const data=[0,97,115,109,1,0,0,0,...section(1,types),...section(3,functions),
    ...section(7,exports),...section(10,bodies)];
  const bytes=Buffer.alloc(data.length);
  bytes.set(data);
  if(bytes.length>65536 || !WebAssembly.validate(bytes))throw Error('Invalid Wasm lowering');
  return {type:frames[entry].type,bytes};
}

function profile(plan) {
  function compileTyped(mod,target) {
    if(target!==targetName || arguments.length!==2)throw Error('Unsupported Wasm target or options');
    return encode(plan(mod));
  }
  function compileSource(source,target,optimize=false) {
    if(target!==targetName || typeof optimize!=='boolean'||arguments.length>3)
      throw Error('Unsupported Wasm target or options');
    if(typeof source!=='string'||source.length>8192||Buffer.byteLength(source)>8192||
        !source.isWellFormed()||source.includes('\0'))throw Error('Invalid scalar source');
    const mod=fromScalarIR(lower(source));
    if(optimize)plan(mod); // check dead and oversized work before folding
    return compileTyped(optimize?optimizeModule(mod).module:mod,target);
  }
  return {compileTyped,compileSource};
}

function compileModule16(entry,libs,target) {
  if(target!==targetName || arguments.length!==3)throw Error('Unsupported Wasm target or options');
  return encode(require('../typed-slots').lowerModule16(entry,libs));
}

// The helper has a private fuel-first signature. Never return its unchecked
// Wasm export or a binary with that export to the host.
function bindModule16(entry,libs) {
  if(arguments.length!==2)throw Error('Expected module sources only');
  const {plan,fnIndex,argumentsFor}=require('../module-call/checked').select(entry,libs);
  const {bytes}=encode(plan,fnIndex);
  const mod=new WebAssembly.Module(bytes);
  if(WebAssembly.Module.imports(mod).length || WebAssembly.Module.exports(mod).length!==1)
    throw Error('Unexpected callable interface');
  const {selected}=new WebAssembly.Instance(mod).exports;
  return function invoke(values,fuel=MAX_FUEL) {
    if(arguments.length>2)throw Error('Unexpected call options');
    return selected(fuel,...argumentsFor(values,fuel));
  };
}

module.exports={bindModule16,compileModule16,...profile(lowerRepeats),twoRepeats:profile(lowerRepeatPair)};
