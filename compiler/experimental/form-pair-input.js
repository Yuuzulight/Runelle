'use strict';
const {encode,decode}=require('./form-input');
const {parse}=require('../../runelle/pure');

// Only exact, ordered declarations have a wire identity. Bind before taking
// any data. A tag confirms the preselected schema and cannot select one.
const schemas=new Map();
function register(tag,record,fields,collection,result) {
  const key=JSON.stringify([[record,fields],[collection,record,8],[result,'Int',8]]);
  schemas.set(key,tag);
  return key;
}
const reading=register(0x52,'Reading',[['value','Int'],['enabled','Bool']],'Readings','Scores');
register(0x53,'Span',[['start','Int'],['width','Int']],'Spans','Offsets');
const known=key=>schemas.has(key);

function forSource(source) {
  if (typeof source!=='string') throw Error('Invalid pair source');
  const p=parse(source);
  if (!p.hasInput || p.data.size!==3) throw Error('Invalid pair source');
  const defs=Array.from(p.data,([id,d])=>{
    if (d.kind==='collection') return [id,d.element,d.capacity];
    if (d.kind!=='struct') throw Error('Invalid pair source');
    return [id,Array.from(d.members,([field,m])=>[field,m.type])];
  });
  return bind(JSON.stringify(defs));
}

// V2 obtains an exact descriptor only from the verified, closed source IR.
// No codec factory accepts a caller-supplied descriptor or a data frame.
function derive(source) {
  if (typeof source!=='string') throw Error('Invalid pair source');
  const wire=require('./form-ir').pairInput2.lower(source);
  return bind(JSON.stringify(JSON.parse(wire)[1]),2);
}

function map8(source){
  const wire=require('./form-pair-map8').lower(source);
  return bind(JSON.stringify(JSON.parse(wire)[1]),3);
}

function filter8(source){
  const wire=require('./form-pair-map8').filter8.lower(source);
  return bind(JSON.stringify(JSON.parse(wire)[1]),3);
}

function any8(source){
  const wire=require('./form-pair-map8').any8.lower(source);
  return bind(JSON.stringify(JSON.parse(wire)[1]),3);
}

function variable(source) {
  if (typeof source!=='string') throw Error('Invalid pair source');
  const wire=require('./form-ir').pairInput3.lower(source);
  return bind(JSON.stringify(JSON.parse(wire)[1]),3);
}

function bind(key,version=1) {
  const capacity=version===3?8:2;
  const end=count=>4+8*(version===3?count:2);
  const descriptor=version>=2?key:'';
  const tag=version>=2?descriptor.length:schemas.get(key);
  if (!tag) throw Error('Unknown pair schema');
  const [[record,fields]]=JSON.parse(key);
  function check(ok,reason) { if (!ok) throw Error('Invalid '+record+' '+reason); }
  function pack(...values) {
    check(values.length<=2*capacity && values.length%2===0,'arity');
    const offset=end(values.length/2);
    const payload=Buffer.alloc(offset+descriptor.length);
    payload.set([version,tag,capacity,values.length/2]);
    payload.write(descriptor,offset,'ascii');
    for (const [i,x] of values.entries()) {
      const bool=fields[i%2][1]==='Bool';
      check(bool?typeof x==='boolean':Number.isInteger(x) && (x|0)===x,'fields');
      payload.writeInt32LE(Number(x),4+i*4);
    }
    return encode(payload);
  }

  function unpack(frame) {
    const bytes=decode(frame);
    check(bytes.length>=4 && bytes[0]===version && bytes[1]===tag &&
      bytes[2]===capacity && bytes[3]<=capacity,'frame');
    const offset=end(bytes[3]);
    check(bytes.length===offset+descriptor.length,'frame');
    // Compare every descriptor byte. Never parse received bytes as names.
    for (let j=0;j<descriptor.length;j++) check(bytes[offset+j]===descriptor.charCodeAt(j),'frame');
    const rows=[];
    for (let i=0;4+i*8<offset;i++) {
      const base=4+i*8;
      if (i>=bytes[3]) {
        check(bytes.slice(base,base+8).every(x=>x===0),'frame');
        continue;
      }
      const row=version>=2?Object.create(null):{};
      for (const [j,[name,type]] of fields.entries()) {
        const p=base+4*j;
        const word=bytes[p]|bytes[p+1]<<8|bytes[p+2]<<16|bytes[p+3]<<24;
        if (type==='Bool') check(word===0 || word===1,'frame');
        row[name]=type==='Bool'?word===1:word;
      }
      rows.push(Object.freeze(row));
    }
    return Object.freeze({bytes,rows:Object.freeze(rows)});
  }
  return Object.freeze(version>=2?{tag,record,pack,unpack,descriptor}:{tag,record,pack,unpack});
}

// Preserve the original Reading-only interface.
const {pack,unpack}=bind(reading);
module.exports=Object.freeze({known,forSource,derive,variable,map8,filter8,any8,pack,unpack});
