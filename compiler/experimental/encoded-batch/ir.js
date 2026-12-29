'use strict';
// Private EBIR1 interpreter. No dependency on model.js or a host decoder.
const {types}=require('node:util');
const bounded=(x,n)=>Number.isInteger(x) && x>=0 && x<=n;
const tuple=(x,n)=>Array.isArray(x) && x.length===n;
function need(ok,code='InvalidBatchIR') {
  if (!ok) throw new RangeError(code);
}

// Entry projections are pure. Scans advance a separate linear effect token.
function lower(cap) {
  need(bounded(cap,24),'PrefixLimit');
  const rows=[],out=[];
  for (let i=0;i<4;i++) {
    const id=rows.length;
    rows.push(['entry',id,'Entry',i],['base64',id+1,'Item',id,i,i+1]);
    out.push(id+1);
  }
  return JSON.stringify(['EBIR1',cap,rows,['return','Outcome',4,out]]);
}

function verify(wire) {
  need(typeof wire==='string' && wire.length<=512);
  let p;
  try { p=JSON.parse(wire); } catch { need(false); }
  need(tuple(p,4) && p[0]==='EBIR1' && bounded(p[1],24) && tuple(p[2],8));
  const [,cap,rows,end]=p;
  const entries=new Map(),slots=new Set(),outputs=[];
  for (const [id,row] of rows.entries()) {
    need(Array.isArray(row) && row[1]===id);
    if (row[0]==='entry') {
      const slot=row[3];
      need(tuple(row,4) && row[2]==='Entry' && bounded(slot,3) && !slots.has(slot));
      entries.set(id,slot);
      slots.add(slot);
    } else {
      const before=outputs.length;
      need(tuple(row,6) && row[0]==='base64' && row[2]==='Item');
      need(entries.get(row[3])===before && row[4]===before && row[5]===before+1);
      outputs.push(id);
    }
  }
  need(outputs.length===4 && tuple(end,4) && end[0]==='return' &&
    end[1]==='Outcome' && end[2]===4 && tuple(end[3],4));
  need(outputs.every((id,i)=>end[3][i]===id) && JSON.stringify(p)===wire);
  return {cap,rows,end}; // No caller-supplied parsed object is executable.
}

const typed=Object.getPrototypeOf(Uint8Array.prototype);
const intrinsic=name=>Object.getOwnPropertyDescriptor(typed,name).get;
const storage=intrinsic('buffer'),size=intrinsic('byteLength');
function snapshot(frame) {
  const check=ok=>need(ok,'InvalidBatchFrame');
  check(types.isUint8Array(frame) && size.call(frame)===528 &&
    !types.isSharedArrayBuffer(storage.call(frame)));
  const bytes=new Uint8Array(528);
  bytes.set(frame);
  check(bytes[0]===69 && bytes[1]===66 && bytes[2]===48 && bytes[3]===49);
  const count=bytes[4];
  check(count<=4 && (bytes[5]|bytes[6]|bytes[7])===0);
  const entries=[];
  let cursor=16;
  for (let slot=0;slot<4;slot++) {
    const pos=8+2*slot, units=bytes[pos]+256*bytes[pos+1];
    if (slot>=count) check(units===65535);
    else if (units===65535) entries.push(null);
    else {
      const end=cursor+units*2;
      check(units<=128 && end<=528);
      entries.push({start:cursor,units});
      cursor=end;
    }
  }
  for (;cursor<528;cursor++) check(bytes[cursor]===0);
  return {bytes,entries};
}

function sextet(x) {
  if (x>=65 && x<=90) return x-65;
  if (x>=97 && x<=122) return x-71;
  if (x>=48 && x<=57) return x+4;
  return x===43?62:x===47?63:-1;
}
const invalid=Object.freeze({kind:'Invalid'});
const absent=Object.freeze({kind:'Absent'});

// Rolling bit accumulator. Prefix bytes stay private until the final
// padding and residual bits have passed. No lookahead on '='.
function summarize(entry,slot,bytes,cap,state) {
  if (entry===null) return absent;
  if (entry.units%4) return invalid;
  let bits=0,rest=0,pads=0,length=0;
  const prefix=[];
  for (let j=0;j<entry.units;j++) {
    if (state.spent===state.budget)
      return Object.freeze({kind:'ScanLimit',spent:state.spent,slot,offset:j});
    state.spent++;
    const at=entry.start+2*j;
    const x=bytes[at]+256*bytes[at+1];
    if (state.trace) state.trace.push(Object.freeze([slot,j]));
    if (x===61 && j>=entry.units-2) { pads++; continue; }
    const v=sextet(x);
    if (v<0 || pads) return invalid;
    rest=(rest<<6)|v;
    bits+=6;
    if (bits>=8) {
      bits-=8;
      if (length<cap) prefix.push(rest>>bits);
      length++;
      rest&=(1<<bits)-1;
    }
  }
  if (rest!==0) return invalid;
  need(bits===2*pads && length===entry.units/4*3-pads && length<=96 &&
    prefix.length===Math.min(cap,length),'InternalBatchResult');
  return Object.freeze({kind:'Valid',length,prefix:Object.freeze(prefix)});
}

function prepare(wire,frame) {
  const {cap,rows,end}=verify(wire);
  const {bytes,entries}=snapshot(frame);
  function evaluate(budget,trace) {
    need(bounded(budget,256),'BudgetLimit');
    const state={budget,spent:0,trace};
    const values=[];
    let token=0;
    for (const [op,id,,operand,before,after] of rows) {
      if (op==='entry') {
        values[id]=operand; // slot handle, including statically inactive slots
        continue;
      }
      const slot=values[operand];
      need(token===before && slot===token,'InternalBatchOrder');
      if (slot<entries.length) {
        const item=summarize(entries[slot],slot,bytes,cap,state);
        if (item.kind==='ScanLimit') return item;
        values[id]=item;
      }
      token=after;
    }
    need(token===end[2] && state.spent<=budget,'InternalBatchOrder');
    const results=end[3].slice(0,entries.length).map(id=>values[id]);
    return Object.freeze({kind:'Complete',spent:state.spent,results:Object.freeze(results)});
  }
  return Object.freeze({
    run:budget=>evaluate(budget,null),
    audit(budget) {
      const reads=[];
      const outcome=evaluate(budget,reads);
      return Object.freeze({outcome,reads:Object.freeze(reads)});
    }
  });
}
module.exports={lower,verify,prepare};
