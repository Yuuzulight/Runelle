'use strict';

// Private Linux x64 text only. Never accepts addresses or code.
// Every reached V1 visit has one fixed ordinal, even on a faulting prefix.
const v1=require('./bytes-explicit-v1');
const v2=require('./bytes-explicit-v2');

const v3=require('./bytes-explicit-v3');
function encode(wire,plan,profile,homes,proof) {
  profile.check(wire,plan);
  const conditional=profile!==v1;
  const [,rows,root]=JSON.parse(plan);
  const bytes=[], labels=new Map(), fixups=[], loops=[];
  let locations=[];
  let slots=0, fuel=0;
  const put=(...xs)=>bytes.push(...xs);
  const word=x=>put(x&255,x>>>8&255,x>>>16&255,x>>>24);
  const label=name=>labels.set(name,bytes.length);
  function jump(name,...op) {
    put(...op);
    fixups.push([bytes.length,name]);
    word(0);
  }
  function load(id,reg) {
    const loc=locations[id];
    if (!loc) throw Error('Missing scalar location');
    if ('reg' in loc) {
      if (loc.reg>=8) put(0x44);
      put(0x89,0xc0+8*(loc.reg&7)+reg);
    } else if ('constant' in loc) {
      put(0xb8+reg); word(loc.constant);
    } else {
      put(0x8b,0x84+8*reg,0x24); word(loc.offset);
    }
  }
  function write(id) {
    const loc=locations[id];
    if ('reg' in loc) {
      if (loc.reg>=8) put(0x41);
      put(0x89,0xc0+(loc.reg&7));
    } else {
      put(0x89,0x84,0x24); word(loc.offset);
    }
  }
  function save(id) {
    const home=homes?homes.get(id):slots++;
    if (typeof home==='string') {
      locations[id]={reg:{esi:6,r10d:10,r11d:11}[home]};
      write(id);
      return;
    }
    if (!Number.isInteger(home)||home<0) throw Error('Missing spill');
    const offset=128+4*home;
    if (offset>1020) throw Error('Explicit slot limit');
    locations[id]={offset};
    write(id);
  }
  // V1 has a constant reached ordinal. V2 keeps a runtime total across
  // joins and settles each straight prefix before any operation or edge.
  function count() {
    if (!conditional) { put(0x41,0xb9); word(fuel); }
  }
  function settle() {
    if (!conditional || !fuel) return;
    if (fuel<=127) put(0x41,0x83,0xc1,fuel);
    else { put(0x41,0x81,0xc1); word(fuel); }
    if (!proof?.fuel) {
      put(0x41,0x81,0xf9); word(10000);
      jump('exhausted',0x0f,0x87);
    }
    fuel=0;
  }
  const scopes=[];
  put(0x48,0x81,0xec); word(1024);
  put(0x45,0x31,0xc0);
  if (conditional) put(0x45,0x31,0xc9);
  for (const [op,id,type,k,refs,acc,index] of rows) {
    if (op==='visit') {
      if (!conditional && fuel===10000) {
        count();
        jump('Limit',0xe9);
        break;
      }
      fuel++;
      continue;
    }
    if (op==='bind' || op==='input') continue;
    if (op==='const') { locations[id]={constant:k}; continue; }
    if (op==='param' || op==='call') { locations[id]=locations[refs[0]]; continue; }
    settle();
    if (op==='loop') {
      // Both operands have completed. Unsigned comparison rejects negatives.
      load(refs[0],0);
      load(refs[1],1);
      put(0x3d); word(10000);
      jump('Limit',0x0f,0x87);
      const limit='n'+id;
      loops.push({outer:locations,limit,acc,index});
      locations=[];
      save(limit);
      put(0x89,0xc8);
      save(acc);
      put(0x31,0xc0);
      save(index);
      label('test'+id);
      // EAX contains zero on entry or the incremented index on the backedge.
      put(0x3b,0x84,0x24); word(locations[limit].offset);
      jump('exit'+id,0x0f,0x83);
      continue;
    }
    if (op==='next') {
      const loop=loops.at(-1);
      load(type,0); // verified body result
      write(loop.acc);
      load(loop.index,0);
      put(0xff,0xc0);
      write(loop.index);
      jump('test'+id,0xe9);
      continue;
    }
    if (op==='exit') {
      const loop=loops.pop();
      label('exit'+id);
      load(loop.acc,0);
      locations=loop.outer;
      save(id);
      continue;
    }
    if (op==='branch') {
      load(type,0); // branch row's third field is the predicate ID
      put(0x85,0xc0);
      jump('else'+id,0x0f,0x84);
      scopes.push(locations.length);
      continue;
    }
    if (op==='yield') {
      load(k,0);
      // IDs increase in visit order. Remove arm-local definitions but
      // never recycle their physical slots. EAX alone crosses this edge.
      locations.length=scopes.at(-1);
      if (type===0) {
        jump('join'+id,0xe9);
        label('else'+id);
      }
      continue;
    }
    if (op==='merge') {
      scopes.pop();
      label('join'+id);
      save(id);
      continue;
    }
    if (op==='length') {
      put(0x8b,0x47,4);
    } else if (op==='byte') {
      load(refs[1],0);
      count();
      // Unsigned index >= validated length also rejects negative i32.
      if (proof?.omit.get(id)!=='byte') {
        put(0x3b,0x47,4);
        jump('Bounds',0x0f,0x83);
      }
      put(0x0f,0xb6,0x44,0x07,8,0x41,0xff,0xc0);
    } else {
      load(refs[0],0);
      load(refs[1],1);
      if (op==='lt' || op==='eq') {
        put(0x39,0xc8,0x0f,op==='lt'?0x9c:0x94,0xc0,0x0f,0xb6,0xc0);
      } else if (op==='div') {
        count();
        put(0x85,0xc9);
        jump('Division',0x0f,0x84);
        put(0x3d); word(-2147483648);
        jump(id,0x0f,0x85);
        put(0x83,0xf9,0xff);
        jump('Overflow',0x0f,0x84);
        label(id);
        put(0x99,0xf7,0xf9);
      } else {
        count();
        if (op==='add') put(0x01,0xc8);
        else if (op==='sub') put(0x29,0xc8);
        else if (op==='mul') put(0x0f,0xaf,0xc1);
        else throw Error('Unexpected explicit operation');
        if (proof?.omit.get(id)!==op) jump('Overflow',0x0f,0x80);
      }
    }
    save(id);
  }
  settle();
  if (locations[root]) {
    load(root,0);
    count();
    put(0x48,0x98); // sign extend successful i32 before packing counters
  }
  label('done');
  put(0x44,0x89,0xca,0x49,0xc1,0xe0,32,0x4c,0x09,0xc2);
  put(0x48,0x81,0xc4); word(1024); put(0xc3);
  for (const [i,name] of ['Overflow','Division','Limit','Bounds'].entries()) {
    label(name);
    put(0xb8); word(0x80000000+i);
    jump('done',0xe9);
  }
  if (conditional) {
    label('exhausted');
    put(0x41,0xb9); word(10000);
    jump('Limit',0xe9);
  }
  const code=Buffer.from(bytes);
  if (code.length>65536) throw Error('Explicit text limit');
  for (const [at,name] of fixups) {
    if (!labels.has(name)) throw Error('Missing explicit target');
    code.writeInt32LE(labels.get(name)-at-4,at);
  }
  return code;
}
module.exports={
  explicitText:(wire,plan)=>encode(wire,plan,v1),
  conditionalText:(wire,plan)=>encode(wire,plan,v2),
  repeatText:(wire,plan)=>encode(wire,plan,v3),
  rangedText(wire,plan,allocation,certificate) {
    const homes=require('./bytes-allocation').verifyAllocation(wire,plan,allocation);
    const proof=require('./bytes-ranges').verifyRanges(wire,plan,certificate);
    return encode(wire,plan,v3,homes,proof);
  },
  allocatedText(wire,plan,allocation) {
    const homes=require('./bytes-allocation').verifyAllocation(wire,plan,allocation);
    return encode(wire,plan,v3,homes);
  },
};
