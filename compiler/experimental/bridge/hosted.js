'use strict';

// Test-only interpreter for the nullary seed/compiler subset. Decode whole
// templates, including overflow traps and depth guards, before interpreting.
// No executable mappings, pointers, external services or dynamic evaluation.
const assert = require('node:assert/strict');

function decode(blob, guarded) {
  return templatesFor(blob, guarded, null);
}

// Only the pinned sequence and literal drivers can enter this budgeted decoder.
// Its extra instrumentation is private to the hosted oracle.
function decodeSequence(blob,short=false) {
  const returns=blob.length===14353;
  const init=returns || blob.length===14331;
  const outer=init || blob.length===14411;
  const dual=outer || blob.length===13940;
  const arms=dual || blob.length===13335;
  const choice=arms || blob.length===10483;
  const typed=choice || blob.length===8587;
  const nested=typed || blob.length===7363;
  const arith=nested || blob.length===7289;
  const pair=arith || blob.length===4607;
  assert(!short || pair);
  const literal=pair || blob.length===3967;
  assert(literal || blob.length===3262);
  const normalized=Buffer.from(blob);
  const budget=normalized.readUInt32LE(2);
  assert((returns ? [0,49,50,51,52,53,54,55,56,67,68,69,70,71,72,73,81,82,83,84,256] : init ? [0,10,11,16,17,23,24,25,49,50,51,52,63,64,66,67,68,70,71,256] : outer ? [0,16,17,23,24,43,44,45,46,57,58,59,60,61,255,256] : dual ? [0,21,22,29,30,32,33,34,72,73,74,255,256] : arms ? [0,19,20,21,22,47,48,49,50,255,256] : choice ? [0,1,2,3,4,19,20,21,22,255,256] : [0,1,2,3,4,9,10,11,12,255,256]).includes(budget));
  normalized.writeUInt32LE(0,2);
  const digest=require('node:crypto').createHash('sha256').update(normalized).digest('hex');
  const localPredicate=outer && digest==='5d8165cf754d9c079ffbb2ab317429786963ed09b2efe6dcf598fef2dac4114e';
  if (returns) assert.equal(digest,'acfca43dc4d4be247dfc8cbbda5aa3d9ecfa4dfe8494e39b689fecafb6a2b63c');
  else if (init) assert.equal(digest,'2fea3ac47908d055a11562149849c1ca3b5bed5ac5914d259364187958c3d82a');
  else if (!localPredicate) assert.equal(digest,
    outer ? '4c56b8144a19a7c7afbda3bb7722b3d768bfc3b65589351179bc47105791237d' :
    dual ? '0b78318f830b3b7ca1a1eca465ec08e6ba835db6f85f0f520a462e0f5ce7cca0' :
    arms ? '111dddfba98c889954be475ec40d4c465c6ce083b50922ea35ed5bd2bcb09640' :
    choice ? '79c34fc18103bffbd08402a261a0de18a8ac51c875af5966e4f18c1d0ecd3794' :
    typed ? '16e2436a8a2669adef124156f56bbf013ae60b75f7fe11936270119d78fcf5dc' :
    nested ? '53bba176a1328a47973a2da9626dcfafe361b1126f7e35b69a4f5e73ca255bda' :
    arith ? 'f488e578034d71e2486bb7cc7e11688e4ecced0e30168b2f4e3c28cd6af6b3b3' :
    pair ? '0d9c634fd3848826da33061ef4f6f66ba44bd048836b4593903594c4e5a4b790' :
    literal ? 'd566751544c2c04101d7dde6b06200a7b5a2944d2d04dbd17a94e33111f9e891' :
    '9632b685862fdd7edc75b488c6afa2bfcc90a807bff096d4db024ce85cbd5e1e');
  return templatesFor(normalized,true,budget,literal,pair,short,arith,nested);
}

// Only the two independently pinned images get the extra verifier.
// Never relax the historical decoder or accept an arbitrary template set.
function decodeCurrent(blob) {
  const hash=require('node:crypto').createHash('sha256').update(blob).digest('hex');
  const immediate=hash==='3b5925c8ddcf01233167feb499df7b78ef509d96f687694a0a88127901904aaf';
  assert(immediate || hash==='d520699395480e9618afd0b165140c1b519e5bcb84cd76e2acf96b7aff3ba8f4');
  return templatesFor(blob,true,null,false,false,false,false,false,{immediate,arts:91});
}

// Component images are admitted independently of compiler identity.
function decodeComponent(blob) {
  const hash=require('node:crypto').createHash('sha256').update(blob).digest('hex');
  const parser=hash==='f4bb5975ab0981990db6fc151d63dadb54ff6ac1f331911a0df628d1525c0ff9';
  assert(parser || hash==='0cfbdfb7f7fe9ea6339872d58ba03fe2046281b81c5f59b0fdc085dbbf75229e');
  return templatesFor(blob,true,null,false,false,false,false,false,{immediate:true,arts:parser?41:31});
}

function decodeRefusal(blob) {
  const hash=require('node:crypto').createHash('sha256').update(blob).digest('hex');
  const parser=hash==='15de32f5502ad2d19c2da461aa6d6e21bc2069f8d0d4af391e4d5a99a4868561';
  assert(parser || hash==='d58ef475162ef017be95b0abd7ea117707d37033e2b65e789c1b68e1dc4afc8c');
  return templatesFor(blob,true,null,false,false,false,false,false,{immediate:true,arts:parser?41:31});
}

function decodeCells(blob) {
  const hash=require('node:crypto').createHash('sha256').update(blob).digest('hex');
  const parser=hash==='49c8994ef70a578714cafcf98c8a4fb1359938d2054f581e285b80f2344ad75b';
  assert(parser || hash==='28e7256a196fb8f7d8cebcbb8ea4a3c5f324f3c64e87882bd36c886416ce916b');
  return templatesFor(blob,true,null,false,false,false,false,false,{immediate:true,arts:parser?41:31});
}

function decodeState(blob) {
  const hash=require('node:crypto').createHash('sha256').update(blob).digest('hex');
  const parser=hash==='d2364bfacf3d9dc3090c490016b7c78eec760b2c83c0076b50a959484694db50';
  assert(parser || hash==='b37984dccc67e270d827089535a35808060897cbcace5d886ebd5ecbca29f803');
  return templatesFor(blob,true,null,false,false,false,false,false,{immediate:true,arts:parser?41:31});
}

function decodeBump(blob) {
  const hash=require('node:crypto').createHash('sha256').update(blob).digest('hex');
  const parser=hash==='f88d6ecec10ee5c154db6c0c6486871724f4d1c4c7e1dec6d3f90126da349c06';
  assert(parser || hash==='8b0a27eb489c45f13479de7f9e07de9118f315360e9ad3eb30279c7729f8d8b6');
  return templatesFor(blob,true,null,false,false,false,false,false,{immediate:true,arts:parser?41:31});
}

function decodeEat(blob) {
  const hash=require('node:crypto').createHash('sha256').update(blob).digest('hex');
  const parser=hash==='93c778717049216b9579e33d7b8793cfc51556ab534649b163324a76cb8626de';
  assert(parser || hash==='6b115d4447a89ea383c33ba092b17f97a8a3a888a571c97fd5bb40a8876effb4');
  return templatesFor(blob,true,null,false,false,false,false,false,{immediate:true,arts:parser?41:31});
}

function decodeSpace(blob) {
  const hash=require('node:crypto').createHash('sha256').update(blob).digest('hex');
  const parser=hash==='b4c4d233abe91ffb968a6bd714bab899a875a2b335a4b13cac210376a2369fa9';
  assert(parser || hash==='7e175afa91ebf410bdb5cab823980367d54b6c297dae48178af761e8ad71865e');
  return templatesFor(blob,true,null,false,false,false,false,false,{immediate:true,arts:parser?41:31});
}

// The staged bootstrap driver has an explicit loop budget and a final
// drain. Its exact image is independent of the older sequence profiles.
function decodeStage(blob) {
  const hash=require('node:crypto').createHash('sha256').update(blob).digest('hex');
  assert.equal(hash,'900abc6e3a684cfb22fd75b2bbd969ee527588f8bb068012f2a514516eeabd96');
  assert.equal(blob.subarray(0,6).toString('hex'),'41bdf0010000');
  return templatesFor(blob,true,496,false,false,false,false,false,{stage:true,immediate:true,arts:11});
}

// Walk exact template boundaries in source order. Each art has one final
// return. Pending operands must balance at joins and cannot cross a ret.
function frames(code,arts,entry=6) {
  const starts=new Set(), heights=new Map(), edges=[];
  let start=entry+5, height=0, peak=0, immediates=0;
  assert.equal(code[entry].next,start);
  for (const [key,{op,arg,next}] of Object.entries(code)) {
    const pc=Number(key);
    if (pc===entry) continue;
    if (pc===start) starts.add(start);
    heights.set(pc,[start,height]);
    if (op==='call') assert(starts.has(arg) && arg!==code[entry].arg);
    if (op==='jump' || op==='zero') edges.push([pc,arg]);
    if (op==='push') height++;
    if (['add','sub','mul','band','shr','put','eq','lt'].includes(op)) height--;
    if (op.endsWith('Imm')) immediates++;
    assert(height>=0 && height<=15);
    peak=Math.max(peak,height);
    if (op==='ret') {
      assert.equal(height,0);
      start=next;
    }
  }
  assert.equal(starts.size,arts);
  assert.equal(start,code.length);
  assert.equal(code[entry].arg,[...starts].at(-1));
  for (const [from,to] of edges) assert.deepEqual(heights.get(from),heights.get(to));
  return {peak,immediates};
}

function templatesFor(blob, guarded, budget, literal=false, pair=false, short=false, arith=false, nested=false, current=null) {
  const stage=current?.stage===true;
  const sequence=budget!==null && !stage;
  const init=nested && (blob.length===14331 || blob.length===14353);
  const outer=init || nested && blob.length===14411;
  const dual=outer || nested && blob.length===13940;
  const arms=dual || nested && blob.length===13335;
  const choice=arms || nested && blob.length===10483;
  const typed=choice || nested && blob.length===8587;
  assert(blob.length > 0 && blob.length <= 65536);
  const save = guarded ? '4156' : '', restore = guarded ? '415e' : '';
  const service = offset => save+'41ff57'+offset+restore;
  const trap = '7109b90300000041ff5720';
  const binary = '89c258';
  const templates = {
    literal:'b8', push:'50', ret:'c3', jump:'e9', zero:'85c00f84',
    call:(guarded ? '41ffce7909b90500000041ff5720' : '')+'e8',
    read:service('00'), write:'89c1'+service('08'), get:'89c1'+service('10'),
    put:binary+'89c1'+service('18'), abort:'89c1'+service('20'),
    add:binary+'01d0'+trap, sub:binary+'29d0'+trap, mul:binary+'0fafc2'+trap,
    band:binary+'21d0', shr:binary+'89d1d3e8',
    eq:binary+'39d00f94c00fb6c0', lt:binary+'39d00f9cc00fb6c0',
  };
  if (sequence || stage) {
    const services=['read','put','get','abort'];
    if (stage) services.push('write');
    for (const op of services)
      templates[op]=templates[op].replace('415641ff57','4156415541ff57').replace(/415e$/,'415d415e');
    if (sequence) delete templates.write;
    templates.tick='41ffcd7909b90600000041ff5720';
  }
  if (current?.immediate)
    Object.assign(templates,{addImm:'05',subImm:'2d',mulImm:'69c0',andImm:'25'});
  const patterns = Object.entries(templates).map(([op,hex]) => [op,Buffer.from(hex,'hex')]);
  const code = [];
  let pc = sequence || stage ? 6 : 0;
  if (guarded) {
    assert.equal(blob.subarray(pc,pc+6).toString('hex'),'41be00020000');
    pc += 6;
  }
  while (pc < blob.length) {
    const at = pc;
    const match = patterns.find(([,bytes]) => blob.subarray(pc,pc+bytes.length).equals(bytes));
    assert(match,'unsupported bootstrap instruction at '+pc);
    const [op,bytes] = match;
    pc += bytes.length;
    let arg;
    if (op.endsWith('Imm')) {
      arg=blob.readInt32LE(pc);
      pc+=4;
      if (op!=='andImm') {
        assert.equal(blob.subarray(pc,pc+trap.length/2).toString('hex'),trap);
        pc+=trap.length/2;
      }
    } else if (['literal','jump','zero','call'].includes(op)) {
      arg = blob.readInt32LE(pc);
      pc += 4;
      if (op !== 'literal') arg += pc;
    }
    if (op === 'call' && guarded) {
      assert.equal(blob.subarray(pc,pc+3).toString('hex'),'41ffc6');
      pc += 3;
    }
    code[at] = { op,arg,next:pc };
  }
  const entry = sequence || stage ? 12 : guarded ? 6 : 0;
  assert.equal(code[entry].op,'jump');
  for (const {op,arg,next} of Object.values(code)) {
    if (['jump','zero','call'].includes(op)) assert(Object.hasOwn(code,arg));
    if (op !== 'jump' && op !== 'ret') assert(Object.hasOwn(code,next));
  }
  const shape=current && frames(code,current.arts,entry);
  return function interpret(input,terminalError=false,usage=null) {
    // Optional high-water observations for the two pinned reader images.
    if (usage) Object.assign(usage,{cells:0,cellSeven:0,loops:0,calls:0,operands:0,combined:0});
    if (usage && shape) Object.assign(usage,shape);
    let fuel=budget;
    if (stage) {
      assert(Buffer.isBuffer(input) && input.length<=501 && typeof terminalError==='boolean');
      assert(usage);
      usage.events=[];
    }
    if (sequence) assert(Buffer.isBuffer(input) && input.length<=256 && typeof terminalError==='boolean');
    assert(input.length <= 65536);
    const cells = new Int32Array(65536), out = [], calls = [], values = [];
    let fixes=0,patch=-1;
    let pc = entry, i = 0, a = 0;
    function pop() {
      const floor = calls.length ? calls[calls.length-1][1] : 0;
      if (values.length <= floor) throw Error('bootstrap stack underflow');
      return values.pop();
    }
    function index(n) {
      if (n < 0 || n >= cells.length) throw Error('bootstrap index');
      if (usage) usage.cells=Math.max(usage.cells,n+1);
      return n;
    }
    for (let steps = 0; steps < (stage?200000:30000000); steps++) {
      if (usage) {
        usage.calls=Math.max(usage.calls,calls.length);
        usage.operands=Math.max(usage.operands,values.length);
        usage.combined=Math.max(usage.combined,calls.length+values.length);
      }
      const { op,arg,next } = code[pc];
      pc = next;
      switch (op) {
        case 'literal': a = arg; break;
        case 'addImm': a+=arg; break;
        case 'subImm': a-=arg; break;
        case 'mulImm': a*=arg; break;
        case 'andImm': a&=arg; break;
        case 'push':
          if (values.length >= 4096) throw Error('bootstrap stack');
          values.push(a); break;
        case 'jump':
          if (usage && arg<next) usage.loops++;
          pc = arg; break;
        case 'zero': if (!a) pc = arg; break;
        case 'tick':
          if (stage) usage.events.push(['tick',fuel]);
          if (!fuel--) return {status:6,bytes:Buffer.alloc(0)};
          break;
        case 'call':
          if (sequence && !literal && arg===57 && (next===3020 || next===3261)) {
            for (const word of [cells[1],cells[0],cells[2],i,fuel,cells[6]]) {
              for (let j=0;j<32;j+=8) out.push((word>>>j)&255);
            }
          }
          if (calls.length >= 512) throw Error('bootstrap depth');
          calls.push([next,values.length]); pc = arg; break;
        case 'ret': {
          if (!calls.length) {
            assert.equal(values.length,0);
            if (literal) {
              assert.equal(a,-1);
              if (arith) assert.equal(cells[7],0);
              if (choice) {
                if (arms) assert.equal(cells[40],0);
                assert.deepEqual([fixes,patch,cells[71],cells[60]],[2,-1,0,0]);
              } else if (typed) {
                assert.equal(cells[71],0);
                assert.equal(cells[60],out.length>5 && out.at(-1)===192 ? 63 : 0);
              }
              if (nested) assert(cells[3]>=5 && cells[3]<=(outer ? 195 : dual ? 170 : arms ? 160 : choice ? 234 : 74));
              else assert.equal(cells[3],arith ? (cells[8]===14252 ? 28 : 27) : pair ? 11 : 5);
              assert.equal(out.length,cells[3]);
              return {status:0,bytes:Buffer.from(out)};
            }
            if (sequence) {
              assert.equal(a,cells[1]);
              assert.equal(out.length,72);
              return {status:0,bytes:Buffer.from(out)};
            }
            return { status:a, bytes:Buffer.from(out) };
          }
          const [resume,depth] = calls.pop();
          assert.equal(values.length,depth);
          pc = resume; break;
        }
        case 'read':
          if (stage) usage.events.push(['read',i]);
          if ((stage || sequence) && i===input.length && terminalError) return {status:3,bytes:Buffer.alloc(0)};
          a = i < input.length ? input[i++] : -1; break;
        case 'write':
          if (stage) {
            assert(cells[9]===out.length && out.length<cells[3] && cells[3]<=248);
            assert.equal(a,cells[32+cells[9]]);
            usage.events.push(['write',a]);
          }
          assert(a >= 0 && a <= 255 && out.length < 65536);
          out.push(a); a = 0; break;
        case 'get':
          if (stage) assert([0,1,2,3,4,8,9].includes(a) ||
            (a===32+cells[9] && cells[9]<cells[3] && cells[3]<=248));
          if (dual && (a===3700 || a===3701)) assert(a===3699+cells[41] && cells[41]<=cells[40]);
          else if (arms && a===3700) assert.equal(cells[40],1);
          else if (nested && a>=100) assert(a===99+cells[7] && a>=100 && a<=(choice?104:101));
          a = cells[index(a)]; break;
        case 'put': {
          const k=index(pop());
          if (stage) {
            const byte=a>=0 && a<=255;
            assert((k===0 && (byte || a===-1)) ||
              (k===1 && a===cells[1]+1 && a<=8192) ||
              (k===2 && (a===40 || a===41)) ||
              (k===3 && a===cells[3]+1 && a<=248) ||
              ((k===4 || k===8) && byte) ||
              (k===9 && a===cells[9]+1 && a<=cells[3]) ||
              (k===32+cells[3] && cells[3]<248 && a===cells[4] && byte));
            usage.events.push(['put',k,a]);
          }
          if (usage && k===7) usage.cellSeven=Math.max(usage.cellSeven,a);
          if (nested && k===7) assert(a>=0 && a<=(choice?5:2) && Math.abs(a-cells[7])===1);
          if (dual && k===40) assert(a>=0 && a<=2 && Math.abs(a-cells[40])===1);
          else if (arms && k===40) assert.equal(a,1-cells[40]);
          if (dual && (k===3700 || k===3701)) assert(k===3700+cells[40] && a>256);
          else if (arms && k===3700) assert(cells[40]===0 && a>256);
          else if (nested && k>=100 && k<4096) assert(k===100+cells[7] && k<=(choice?104:101));
          if (choice && k===5 && a<out.length) {
            assert(fixes<2 && patch===-1 && a>=4 && a+4<out.length);
            assert.equal(out[a-1],fixes ? 233 : 132);
            assert.deepEqual(out.slice(a,a+4),[0,0,0,0]);
            patch=a;
          }
          if (choice && patch!==-1 && k>=4096) {
            assert.equal(k,4096+patch);
            assert.equal(cells[6],out.length-cells[5]-4);
            assert(a>=0 && a<=255);
            out[patch++]=a;
            if (patch===cells[5]+4) {
              assert.equal(Buffer.from(out).readInt32LE(cells[5]),cells[6]);
              fixes++;
              patch=-1;
            }
          } else if (literal && k>=4096) {
            if (init && out.length===195) return {status:2,bytes:Buffer.alloc(0)};
            assert(k===4096+out.length && out.length<(outer ? 195 : dual ? 170 : arms ? 160 : choice ? 234 : nested ? 74 : arith ? 28 : pair ? 11 : 5) && a>=0 && a<=255);
            if (short && out.length===(outer ? 194 : dual ? 169 : arms ? 159 : choice ? 233 : typed ? 67 : nested ? 73 : arith ? 26 : 10)) return {status:2,bytes:Buffer.alloc(0)};
            out.push(a);
          }
          cells[k]=a; a=0; break;
        }
        case 'abort': return { status:a, bytes:sequence ? Buffer.alloc(0) : Buffer.from(out) };
        case 'add': a = pop()+a; break;
        case 'sub': a = pop()-a; break;
        case 'mul': a = pop()*a; break;
        case 'band': a = pop() & a; break;
        case 'shr': a = (pop() >>> a)|0; break;
        case 'eq': a = Number(pop() === a); break;
        case 'lt': a = Number(pop() < a); break;
        default: throw Error('bootstrap opcode');
      }
      if (a !== (a|0)) throw Error('bootstrap overflow');
    }
    throw Error('bootstrap budget');
  };
}

module.exports = { decode, decodeSequence, decodeCurrent, decodeComponent, decodeRefusal, decodeCells, decodeState, decodeBump, decodeEat, decodeSpace, decodeStage };
