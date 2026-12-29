'use strict';
// Private pure model. No parser, compiler, filesystem or native interface.
const {types}=require('node:util');
const SLOTS=4, ENTRY=128, TOTAL=256, PREFIX=24;
const HEADER=16, SIZE=HEADER+TOTAL*2, ABSENT=65535;
const MAGIC=0x31304245; // EB01 in little endian
const proto=Object.getPrototypeOf(Uint8Array.prototype);
const getter=name=>Object.getOwnPropertyDescriptor(proto,name).get;
const lengthOf=getter('length'), bufferOf=getter('buffer');
function requireThat(ok,code='InvalidBatchFrame') {
  if (!ok) throw new RangeError(code);
}
function pack(...slots) {
  requireThat(slots.length<=SLOTS,'BatchCount');
  const bytes=new Uint8Array(SIZE);
  const view=new DataView(bytes.buffer);
  view.setUint32(0,MAGIC,true);
  view.setUint32(4,slots.length,true);
  let used=0;
  for (let i=0;i<SLOTS;i++) {
    const text=i<slots.length?slots[i]:null;
    requireThat(text===null || typeof text==='string','BatchType');
    if (text===null) {
      view.setUint16(8+2*i,ABSENT,true);
      continue;
    }
    requireThat(text.length<=ENTRY,'EntryLimit');
    requireThat(text.length<=TOTAL-used,'BatchLimit');
    view.setUint16(8+2*i,text.length,true);
    for (let j=0;j<text.length;j++)
      view.setUint16(HEADER+2*used++,text.charCodeAt(j),true);
  }
  return bytes;
}
const invalid=Object.freeze({kind:'Invalid'});
const absent=Object.freeze({kind:'Absent'});
const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function decode(n,cap,read) {
  if (n%4) return invalid;
  const prefix=[];
  let length=0;
  function emit(byte) {
    if (length<cap) prefix.push(byte);
    length++;
  }
  for (let j=0;j<n;j+=4) {
    const final=j+4===n;
    const a=alphabet.indexOf(read(j));
    if (a<0) return invalid;
    const b=alphabet.indexOf(read(j+1));
    if (b<0) return invalid;
    const third=read(j+2);
    const c=alphabet.indexOf(third);
    if (c<0 && !(final && third==='=')) return invalid;
    const fourth=read(j+3);
    const d=alphabet.indexOf(fourth);
    if (d<0 && !(final && fourth==='=')) return invalid;
    if (c<0 && (d>=0 || (b&15))) return invalid;
    if (c>=0 && d<0 && (c&3)) return invalid;
    emit((a<<2)|(b>>4));
    if (c>=0) emit(((b&15)<<4)|(c>>2));
    if (d>=0) emit(((c&3)<<6)|d);
  }
  return Object.freeze({kind:'Valid',length,prefix:Object.freeze(prefix)});
}
function open(bytes) {
  requireThat(types.isUint8Array(bytes) && !types.isSharedArrayBuffer(bufferOf.call(bytes))
    && lengthOf.call(bytes)===SIZE);
  const owned=new Uint8Array(SIZE);
  owned.set(bytes);
  const view=new DataView(owned.buffer);
  const count=view.getUint32(4,true);
  requireThat(view.getUint32(0,true)===MAGIC && count<=SLOTS);
  const offsets=[],lengths=[];
  let used=0;
  for (let i=0;i<SLOTS;i++) {
    const n=view.getUint16(8+2*i,true);
    requireThat(i<count || n===ABSENT);
    if (i>=count) continue;
    offsets.push(used);
    lengths.push(n);
    if (n===ABSENT) continue;
    requireThat(n<=ENTRY && n<=TOTAL-used);
    used+=n;
  }
  for (let i=HEADER+2*used;i<SIZE;i++) requireThat(owned[i]===0);
  function scan(cap,budget) {
    requireThat(Number.isInteger(cap) && cap>=0 && cap<=PREFIX,'PrefixLimit');
    requireThat(Number.isInteger(budget) && budget>=0 && budget<=TOTAL,'BudgetLimit');
    const stop=Symbol(), results=[];
    let spent=0;
    for (let i=0;i<count;i++) {
      const n=lengths[i],start=spent;
      if (n===ABSENT) { results.push(absent); continue; }
      try {
        results.push(decode(n,cap,j=>{
          requireThat(j===spent-start && j<n,'InternalRead');
          if (spent===budget) throw stop;
          spent++;
          return String.fromCharCode(view.getUint16(HEADER+2*(offsets[i]+j),true));
        }));
      } catch (error) {
        if (error!==stop) throw error;
        return Object.freeze({kind:'ScanLimit',spent,slot:i,offset:spent-start});
      }
    }
    return Object.freeze({kind:'Complete',spent,results:Object.freeze(results)});
  }
  return Object.freeze({scan});
}
module.exports={pack,open};
