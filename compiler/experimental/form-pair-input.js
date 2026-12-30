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

function bind(key) {
  const tag=schemas.get(key);
  if (!tag) throw Error('Unknown pair schema');
  const [[record,fields]]=JSON.parse(key);
  function check(ok,reason) { if (!ok) throw Error('Invalid '+record+' '+reason); }
  function pack(...values) {
    check(values.length<=4 && values.length%2===0,'arity');
    const payload=Buffer.alloc(20);
    payload.set([1,tag,2,values.length/2]);
    for (const [i,x] of values.entries()) {
      const bool=fields[i%2][1]==='Bool';
      check(bool?typeof x==='boolean':Number.isInteger(x) && (x|0)===x,'fields');
      payload.writeInt32LE(Number(x),4+i*4);
    }
    return encode(payload);
  }

  function unpack(frame) {
    const bytes=decode(frame);
    check(bytes.length===20 && bytes[0]===1 && bytes[1]===tag &&
      bytes[2]===2 && bytes[3]<=2,'frame');
    const rows=[];
    for (let i=0;i<2;i++) {
      const base=4+i*8;
      if (i>=bytes[3]) {
        check(bytes.slice(base,base+8).every(x=>x===0),'frame');
        continue;
      }
      const row={};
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
  return Object.freeze({tag,record,pack,unpack});
}

// Preserve the original Reading-only interface.
const {pack,unpack}=bind(reading);
module.exports=Object.freeze({known,forSource,pack,unpack});
