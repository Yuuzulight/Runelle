'use strict';

// Private Linux x64 text only. Never accepts addresses or code.
// Every reached V1 visit has one fixed ordinal, even on a faulting prefix.
const {check}=require('./bytes-explicit-v1');

function explicitText(wire,plan) {
  check(wire,plan);
  const [,rows,root]=JSON.parse(plan);
  const bytes=[], labels=new Map(), fixups=[], locations=[];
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
    if ('constant' in loc) {
      put(0xb8+reg); word(loc.constant);
    } else {
      put(0x8b,0x84+8*reg,0x24); word(loc.offset);
    }
  }
  function save(id) {
    const offset=128+4*slots++;
    if (offset>1020) throw Error('Explicit slot limit');
    locations[id]={offset};
    put(0x89,0x84,0x24); word(offset);
  }
  function count() { put(0x41,0xb9); word(fuel); } // r9d survives idiv
  put(0x48,0x81,0xec); word(1024);
  put(0x45,0x31,0xc0);
  for (const [op,id,,k,refs] of rows) {
    if (op==='visit') {
      if (fuel===10000) {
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
    if (op==='length') {
      put(0x8b,0x47,4);
    } else if (op==='byte') {
      load(refs[1],0);
      count();
      // Unsigned index >= validated length also rejects negative i32.
      put(0x3b,0x47,4);
      jump('Bounds',0x0f,0x83);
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
        jump('Overflow',0x0f,0x80);
      }
    }
    save(id);
  }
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
  const code=Buffer.from(bytes);
  if (code.length>65536) throw Error('Explicit text limit');
  for (const [at,name] of fixups) {
    if (!labels.has(name)) throw Error('Missing explicit target');
    code.writeInt32LE(labels.get(name)-at-4,at);
  }
  return code;
}
module.exports={explicitText};
