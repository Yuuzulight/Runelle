'use strict';
// Data-only. No paths, resolver, native entry, buffers or host callbacks.
const {createHash}=require('node:crypto');
const {permit,boolPermit,target,authorize}=require('./contract');
const digest=s=>createHash('sha256').update(s,'utf8').digest('hex');
const reviewed='a011d17578ce6935d6fae050a26e9cbb55bc691ba454c0dd69522ce0e96e7f40';
function check(ok,reason) { if (!ok) throw Error(reason); }

const offsetDigest='b81baf060c1a79311146f24a58b2f55233412e5127757b02125cfc751180c6cb';
function policy(wire,arch,id) {
  check(arch===target,'Target');
  // Compare the entire canonical document before parsing any fields. In
  // particular a duplicate JSON key cannot override a checked declaration.
  check(typeof wire==='string' && wire.length<=4096 && /^[\x20-\x7e\n]+$/.test(wire) &&
    digest(wire)===(id==='offset'?offsetDigest:reviewed),'Manifest');
  const m=JSON.parse(wire);
  if (id==='offset') {
    check(m.target===arch && m.bindings.length===1,'Target');
    require('./offset').authorizeOffset(JSON.stringify(m.bindings[0].contract),arch);
    return m;
  }
  check(m.target===arch && m.bindings.length===2,'Target');
  m.bindings.forEach(({contract},i)=>{
    const ticket=JSON.stringify(contract);
    check(ticket===[permit,boolPermit][i],'Signature');
    authorize(ticket,arch);
  });
  return m;
}

// Only the trusted runner holds its own issuer. Each instance has a separate
// identity domain. Tokens from another host or from JSON have no standing.
function host() {
  const live=new WeakMap();
  function grant(id) {
    check(id==='literal' || id==='composed' || id==='offset','Denied');
    const token=Object.freeze(Object.create(null));
    live.set(token,id);
    return token;
  }
  function begin(token,wire,arch,id,sourceAndFuel) {
    check(live.has(token),'Denied');
    const allowed=live.get(token);
    live.delete(token);
    check(id===allowed,'Denied');
    const m=policy(wire,arch,id);
    const image=m.images.find(row=>row.id===id);
    check(typeof sourceAndFuel==='string' && sourceAndFuel.length<=4096 &&
      digest(sourceAndFuel)===image.sourceAndFuel,'Provenance');

    // Compare only immutable primitive strings. The runner independently
    // measures each phase from its private build and keeps all ELF checks.
    const expectedInputs=JSON.stringify(m.bindings.map(b=>[b.source,b.reference]));
    const codes=id==='offset'?'O':'DN';
    check([...image.order].every(op=>codes.includes(op)),'Order');
    const expectedObjects=JSON.stringify([image.caller,...m.bindings.map(b=>b.object),
      [...image.order].map(op=>m.bindings[codes.indexOf(op)].contract.name)]);
    let stage=0;
    function advance(want,actual,expected,reason) {
      const prior=stage;
      stage=-1; // Failure, reordering or replay permanently closes this session.
      check(prior===want,'Lifetime');
      check(actual===expected,reason);
      stage=want+1;
    }
    return Object.freeze({
      inputs:value=>advance(0,value,expectedInputs,'Inputs'),
      objects:value=>advance(1,value,expectedObjects,'Objects'),
      consume:value=>advance(2,value,image.elf,'Image')
    });
  }
  return Object.freeze({grant,begin});
}
module.exports=Object.freeze({host});
