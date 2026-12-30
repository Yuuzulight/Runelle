'use strict';
const {wide,all,any,pairAny,pairFilter,pairMap,pairInput,pairInput2,pairInput3,nestedMap,fold,moduleFold,filter,moduleFilter,map,moduleMap,records,moduleRecords,sixteen,moduleSixteen,batch,moduleBatch,repeat,moduleRepeat,moduleInput,moduleText}=require('./form-ir');
const {copyWide,copySixteen}=require('./form-layout');
const {parse}=require('../../runelle/pure');
function check(ok) { if (!ok) throw Error('Invalid wide collection layout'); }
const mapLayoutKind=kind=>kind==='pairMap'||kind==='nestedMap';
const pairLayout=kind=>mapLayoutKind(kind)||kind==='pairAny'||kind==='pairFilter';
const scalar=t=>t==='Int'||t==='Bool';

// Count the simultaneous live bytes below each routine's frame pointer.
// A call keeps all arguments plus the return address and saved RBP live.
function peaks(functions,width,direct) {
  const sizes=[];
  function peak([op,t,k,args]) {
    if (op==='string') return 80; // 16 digit scratch + 64 output
    // Forward a whole last field. Only earlier fields need a spill.
    if (direct && op==='construct') {
      if (args.length===1) return peak(args[0]);
      if (width(t)===96) return Math.max(peak(args[0]),16+peak(args[1]));
    }
    if (op==='construct') return width(t)+Math.max(...args.map(peak));
    // Builders retain a separate owned result across each callback.
    if (op==='filter'||op==='map') return Math.max(peak(args[0]),width(k[0])+width(t)+32+16+sizes[k[1]]);
    if (op==='all'||op==='any') return Math.max(peak(args[0]),width(k[0])+32+16+sizes[k[1]]);
    // One control block survives seed evaluation and every call.
    if (op==='repeat') return Math.max(peak(args[0]),16+peak(args[1]),16+width(t)+32+sizes[k]);
    if (op==='fold') return Math.max(peak(args[0]),width(k[0])+peak(args[1]),width(k[0])+48+16+sizes[k[1]]);
    if (op==='call') {
      let live=0,high=0;
      for (const child of args) {
        high=Math.max(high,live+peak(child));
        live+=width(child[1]);
      }
      return Math.max(high,live+16+sizes[k]);
    }
    if (args.length===2) return Math.max(peak(args[0]),width(args[0][1])+peak(args[1]));
    return Math.max(0,...args.map(peak));
  }
  for (const [,,body] of functions) sizes.push(peak(body));
  return sizes;
}

// Count in 16-byte blocks by replaying the checked source evaluation
// schedule. Include each callee's own frame even for a zero-argument call.
function checkPlan(source,plan,iteration,linked=false,input=false,text=false,derived=false) {
  const state=(iteration==='batch'||iteration==='repeat'),extended=state || iteration==='sixteen';
  const owners=new Set();
  const nested=iteration==='nestedMap',pairs=pairLayout(iteration);
  const forms=pairs || extended || iteration==='records';
  const sites=[];
  let required=false;
  check(typeof plan==='string' && plan.length<=65536);
  const p=linked?require('./form-module-reference')(source):parse(source),rows=[],calls=[],highs=[],limits=new Map();
  check(Boolean(p.hasInput)===input && Boolean(p.hasStrings)===Boolean(text));
  check(!p.hasGenerics && !p.hasTraits && p.data.size<=16);
  for (const [name,d] of p.data) {
    if (forms && d.kind==='struct') {
      check(pairs?d.members.size===2:d.members.size===1 || state && d.members.size===2);
      if (nested) {
        // Source walk counts the leaves of each earlier child separately.
        let cursor=0;
        const fields=[];
        for (const [label,m] of d.members) {
          let bytes=4;
          if (!scalar(m.type)) {
            const child=p.data.get(m.type);
            check(rows.some(([id])=>id===m.type) && child?.kind==='struct' &&
              child.members.size===2 && Array.from(child.members.values()).every(f=>scalar(f.type)));
            bytes=8;
          }
          fields.push([label,m.type,cursor,bytes]);
          cursor+=bytes;
        }
        check(cursor<=16);
        rows.push([name,fields]);
        continue;
      }
      const [[key,field],second]=d.members;
      check(scalar(field.type));
      const layout=[[key,field.type,0,4]];
      if (second) {
        const [label,{type}]=second;
        if (scalar(type)) layout.push([label,type,4,4]);
        else {
          check(!pairs && p.data.get(type)?.kind==='collection');
          owners.add(name);
          layout.push([label,type,16,80]);
        }
      }
      rows.push([name,layout]);
      continue;
    }
    const record=forms && p.data.get(d.element)?.kind==='struct';
    check(d.kind==='collection' && (scalar(d.element)||record) && d.capacity>=1 && d.capacity<=(nested?4:extended?16:8));
    if (pairs) check(record && p.data.get(d.element).members.size===2 || mapLayoutKind(iteration) && scalar(d.element));
    else if (record) check(p.data.get(d.element).members.size===1);
    if (!pairs && (extended?d.capacity>8:record)) required=true;
    const offsets=[];
    for (let i=1;i<=d.capacity;i++) offsets.push((nested?16:pairs?8:4)*i);
    rows.push([name,[d.element,d.capacity,0,offsets]]);
  }
  if (derived) {
    check(input && pairs && rows.length===3);
    const [[record,fields],[,items],[,outputs]]=rows;
    check(fields.length===2 && fields.every(([key,t,offset,width],i)=>
      key.length<=24 && scalar(t) && offset===4*i && width===4));
    check(rows.every(([name])=>name.length<=24) && items[0]===record &&
      items[1]===8 && outputs[0]==='Int' && outputs[1]===8);
    if (derived===3) {
      const schema=[[record,fields.map(([name,type])=>[name,type])],
        ...rows.slice(1).map(([name,[element,cap]])=>[name,element,cap])];
      check(4+8*items[1]+Buffer.byteLength(JSON.stringify(schema))<=256);
    }
  } else if (input && pairs) {
    // Resolve the private tag from source independently of the IR schema.
    const span=rows[0]?.[0]==='Span';
    const record=span?'Span':'Reading';
    const fields=span?'[["start","Int",0,4],["width","Int",4,4]]':
      '[["value","Int",0,4],["enabled","Bool",4,4]]';
    check(rows.length===3 && rows[0][0]===record && JSON.stringify(rows[0][1])===fields);
    for (const [i,id,element] of [[1,record+'s',record],[2,span?'Offsets':'Scores','Int']])
      check(rows[i][0]===id && rows[i][1][0]===element && rows[i][1][1]===8);
  }
  check(rows.some(([,d])=>d[1]>3));
  if (state) check(owners.size>0);
  const blocks=t=>text && t==='String'?5:owners.has(t)?6:p.data.get(t)?.kind==='collection'?(extended||pairs?5:3):1;
  const routines=[...p.functions.values(),{types:[],body:p.root}];
  for (const [id,f] of routines.entries()) {
    if ((pairs||iteration==='any') && f!==routines.at(-1)) check(!f.requires.length && !f.ensures.length);
    const slots=[];
    let address=1,high=0;
    for (const t of f.types.slice().reverse()) {
      slots.unshift([t,address*16,16*blocks(t)]);
      address+=blocks(t);
    }
    calls.push([slots,f.body.type,16*blocks(f.body.type)]);
    function walk(n,live) {
      if (n.kind==='string') {
        check(text && n===f.body && n.args.length<=3 && n.parts.length===n.args.length+1 &&
          n.args.every(a=>a.kind==='param' && a.type==='Int') &&
          n.bytes+11*n.args.length<=64);
        high=Math.max(high,live+5);
        return;
      }
      if (n.kind==='construct') {
        check(forms && n.args.length===p.data.get(n.type).members.size);
        if (text==='direct' && (n.args.length===1 || owners.has(n.type))) {
          const fields=Array.from(p.data.get(n.type).members.values());
          check(scalar(fields[0].type) && fields[0].type===n.args[0].type);
          walk(n.args[0],live);
          if (fields.length===2) {
            check(blocks(fields[1].type)===5 && fields[1].type===n.args[1].type);
            high=Math.max(high,live+1);
            walk(n.args[1],live+1);
          }
          return;
        }
        live+=blocks(n.type);
      }
      high=Math.max(high,live);
      for (const child of n.args||[]) {
        walk(child,live);
        if (n.kind==='call' || (n.kind!=='construct' && n.args.length===2 && child===n.args[0])) live+=blocks(child.type);
      }
      if (n.kind==='length'||n.kind==='byte') {
        check(input && n.args[0].kind==='input' && n.args[0].type==='Bytes' &&
          n.type==='Int' && (n.kind==='length'||n.args[1].type==='Int'));
      }
      if (n.kind==='repeat') {
        check((iteration==='repeat'||derived===3) && n.args.length===2 && n.args[0].type==='Int' &&
          n.args[1].type===n.type && (derived===3?
            n.type===rows[1][0] && n.args[1].kind==='empty' && n.args[0].kind==='byte' &&
            n.args[0].args[1].kind==='const' && n.args[0].args[1].value===3 &&
            n.fn.body.kind==='push' && n.fn.body.args[0].kind==='param' && n.fn.body.args[0].index===0:
            p.data.get(n.type)?.members?.size===2) &&
          limits.has(n.fn) && n.fn.types.length===2 && n.fn.types[0]===n.type &&
          n.fn.types[1]==='Int' && n.fn.body.type===n.type);
        sites.push([id,n.type,routines.indexOf(n.fn),['repeat',16*blocks(n.type),0,4,derived===3?8:10000]]);
        // Count is live already. Add state, index, call frame and callee.
        high=Math.max(high,live+blocks(n.type)+2+limits.get(n.fn));
      }
      if (['any','all','fold','filter','map'].includes(n.kind)) {
        const owner=n.args[0].type,d=p.data.get(owner);
        const primary=mapLayoutKind(iteration)?'map':iteration==='pairAny'?'any':iteration==='pairFilter'?'filter':iteration;
        if (derived===3) check(owner===rows[1][0] && ['fold','all'].includes(n.kind));
        check(limits.has(n.fn) && (derived===3 || primary===n.kind ||
          mapLayoutKind(iteration) && n.kind==='all' ||
          primary==='filter' && n.kind==='fold' ||
          iteration==='map' && ['filter','fold'].includes(n.kind) ||
          forms && !pairs && ['map','filter','fold'].includes(n.kind)));
        if (primary===n.kind || derived===3) required=true;
        if (n.kind==='filter') check(n.type===owner);
        const types=n.fn.types;
        if (n.kind==='fold') {
          check((n.type==='Int'||n.type==='Bool') && n.args[1].type===n.type &&
            types.length===3 && types[0]===n.type && types[1]===d.element &&
            types[2]==='Int' && n.fn.body.type===n.type);
        } else if (n.kind==='map') {
          if (mapLayoutKind(iteration)) check(p.data.get(d.element)?.kind==='struct');
          if (nested) check(Array.from(p.data.get(d.element).members.values()).some(m=>!scalar(m.type)));
          const dest=p.data.get(n.type);
          check(dest && dest.capacity>=d.capacity && types.length===2 &&
            types[0]===d.element && types[1]==='Int' && n.fn.body.type===dest.element);
        } else check(types.length===2 && types[0]===d.element &&
          types[1]==='Int' && n.fn.body.type==='Bool');
        const steps=[];
        for (let slot=1;slot<=d.capacity;slot++) steps.push([slot-1,(nested?16:pairs?8:4)*slot]);
        const site=[id,owner,routines.indexOf(n.fn),steps];
        if (n.kind==='map') site.push(n.type);
        sites.push(site);
        // Fold's receiver is already live during seed evaluation.
        const extra=n.kind==='fold'?4:blocks(owner)+3+(n.kind==='all'||n.kind==='any'?0:blocks(n.type));
        high=Math.max(high,live+extra+limits.get(n.fn));
      }
      if (n.kind==='call') {
        check(limits.has(n.fn));
        high=Math.max(high,live+1+limits.get(n.fn));
      }
    }
    walk(f.body,0);
    limits.set(f,high);
    highs.push(16*high);
    check(24+16+16*high<=65536);
  }
  if (iteration) check(required);
  if (derived===3) check(sites.filter(site=>site[3][0]==='repeat').length===1);
  if (iteration==='repeat') check(sites.some(site=>site[3][0]==='repeat'));
  const version={repeat:'RepeatSlots1',batch:'BatchSlots1',sixteen:'SixteenSlots1',records:'RecordSlots1',map:'MapSlots1',filter:'FilterSlots1',fold:'FoldSlots1',nestedMap:'NestedMapSlots1',pairMap:'PairMapSlots1',pairFilter:'PairFilterSlots1',pairAny:'PairAnySlots1',any:'AnySlots1',all:'AllSlots1'}[iteration];
  if (input) {
    // Wrapper saves 24 bytes below its return address, then R12
    // remains fixed. The entire by-value frame lies above the call.
    const frame=24+8;
    const expected=[text==='direct'?'DirectTextSlots1':text?'TextSlots1':derived===3?'PairInputSlots3':derived?'PairInputSlots2':iteration==='pairMap'?'PairInputSlots1':'InputSlots1',rows,calls,highs,sites,[frame+4,frame+8,256]];
    if (text) expected.push([0,8,16,64]);
    check(plan===JSON.stringify(expected));
    return;
  }
  check(plan===JSON.stringify(iteration?[version,rows,calls,highs,sites]:
    ['CollectionSlots2',rows,calls,highs]));
}

function build(source,wire,iteration,linked=false,input=false,text=false,derived=false) {
  const profiles=linked?
    {repeat:moduleRepeat,batch:moduleBatch,sixteen:moduleSixteen,records:moduleRecords,map:moduleMap,filter:moduleFilter,fold:moduleFold}:
    {repeat,batch,sixteen,records,map,filter,fold,all,any,pairAny,pairFilter,pairMap,nestedMap};
  if (text) moduleText.validate(source,wire);
  else if (derived===3) pairInput3.validate(source,wire);
  else if (derived) pairInput2.validate(source,wire);
  else if (input && iteration==='pairMap') pairInput.validate(source,wire);
  else if (input) moduleInput.validate(source,wire);
  else (iteration?profiles[iteration]:wide).prepare(source,wire);
  const [,defs,fns]=JSON.parse(wire);
  const nested=iteration==='nestedMap',stride=nested?16:pairLayout(iteration)?8:4;
  const rows=defs.map(([owner,t,n])=>{
    if (!Array.isArray(t)) return [owner,[t,n,0,Array.from({length:n},(_,i)=>stride*(i+1))]];
    if (nested) {
      const first=scalar(t[0][1])?4:8;
      return [owner,t.map(([key,type],i)=>[key,type,i?first:0,scalar(type)?4:8])];
    }
    return [owner,t.map(([key,type],i)=>scalar(type)?[key,type,4*i,4]:[key,type,16,80])];
  });
  const table=new Map(rows);
  const span=pairLayout(iteration)||iteration==='sixteen'||(iteration==='batch'||iteration==='repeat')?80:48;
  const width=t=>text && t==='String'?80:table.get(t)?.length===4?span:table.get(t)?.[1]?.[3]===80?96:16;
  const calls=fns.map(([params,t])=>{
    let end=16+params.reduce((n,p)=>n+width(p),0);
    return [params.map(p=>[p,end-=width(p),width(p)]),t,width(t)];
  });
  const version=iteration?{repeat:'RepeatSlots1',batch:'BatchSlots1',sixteen:'SixteenSlots1',records:'RecordSlots1',nestedMap:'NestedMapSlots1',pairMap:'PairMapSlots1',pairFilter:'PairFilterSlots1',pairAny:'PairAnySlots1',any:'AnySlots1',all:'AllSlots1',fold:'FoldSlots1',filter:'FilterSlots1',map:'MapSlots1'}[iteration]:
    'CollectionSlots2';
  const record=[version,rows,calls,peaks(fns,width,text==='direct')];
  if (iteration) {
    const sites=[];
    function collect(id,[op,t,k,args]) {
      for (const child of args) collect(id,child);
      if (op==='repeat') sites.push([id,t,k,['repeat',width(t),0,4,derived===3?8:10000]]);
      if (['any','all','fold','filter','map'].includes(op)) {
        const row=[id,k[0],k[1],table.get(k[0])[3].map((at,i)=>[i,at])];
        if (op==='map') row.push(t);
        sites.push(row);
      }
    }
    fns.forEach((fn,id)=>collect(id,fn[2]));
    record.push(sites);
  }
  if (input) {
    record[0]=text==='direct'?'DirectTextSlots1':text?'TextSlots1':derived===3?'PairInputSlots3':derived?'PairInputSlots2':iteration==='pairMap'?'PairInputSlots1':'InputSlots1';
    record.push([36,40,256]);
    if (text) record.push([0,8,16,64]);
  }
  const plan=JSON.stringify(record);
  checkPlan(source,plan,iteration,linked,input,text,derived);
  function encode(owner,...items) {
    check(table.get(owner)?.length===4);
    const [type,capacity,start,offsets]=table.get(owner);
    check(items.length<=capacity);
    const bytes=new Uint8Array(span),view=new DataView(bytes.buffer);
    view.setUint32(start,items.length,true);
    items.forEach((v,i)=>{
      if (nested) {
        function put(t,value,at) {
          if (scalar(t)) {
            check(t==='Bool'?typeof value==='boolean':Number.isInteger(value) && (value|0)===value);
            view.setInt32(at,Number(value),true);
            return;
          }
          check(Array.isArray(value) && value.length===2 && value[0]===t &&
            Array.isArray(value[1]) && value[1].length===2);
          table.get(t).forEach(([,child,delta],j)=>put(child,value[1][j],at+delta));
        }
        put(type,v,offsets[i]);
        return;
      }
      if (pairLayout(iteration) && !scalar(type)) {
        check(Array.isArray(v) && v.length===5 && v[0]===type);
        table.get(type).forEach(([key,kind,at],j)=>{
          const x=v[2*j+2];
          check(v[2*j+1]===key && (kind==='Bool'?typeof x==='boolean':Number.isInteger(x) && (x|0)===x));
          view.setInt32(offsets[i]+at,Number(x),true);
        });
        return;
      }
      if (!scalar(type)) {
        const [[field,kind]]=table.get(type);
        check(Array.isArray(v) && v.length===3 && v[0]===type && v[1]===field);
        v=v[2];
        check(kind==='Bool'?typeof v==='boolean':Number.isInteger(v) && (v|0)===v);
      } else check(type==='Bool'?typeof v==='boolean':Number.isInteger(v) && (v|0)===v);
      view.setInt32(offsets[i],Number(v),true);
    });
    return bytes;
  }
  if ((iteration==='batch'||iteration==='repeat')) {
    function encodeState(owner,first,values) {
      const row=table.get(owner);
      check(row?.length===2 && row[1][3]===80 && Array.isArray(values) && values.length<=16);
      check(row[0][1]==='Bool'?typeof first==='boolean':Number.isInteger(first) && (first|0)===first);
      const bytes=new Uint8Array(96);
      new DataView(bytes.buffer).setInt32(0,Number(first),true);
      bytes.set(encode(row[1][1],...values),16);
      return bytes;
    }
    return Object.freeze({plan,encode,encodeState});
  }
  return Object.freeze({plan,encode});
}

function decode(source,expected,actual,bytes,record=false,extended=false) {
  const data=parse(source).data,d=data.get(expected);
  if (extended) record=!scalar(d?.element);
  const fields=record && data.get(d?.element)?.kind==='struct'?Array.from(data.get(d.element).members):null;
  if (record) check(fields && fields.length===1 && scalar(fields[0][1].type));
  check(expected===actual && d?.kind==='collection' && d.capacity<=(extended?16:8) &&
    (record || scalar(d.element)));
  const b=Buffer.from(extended?copySixteen(bytes):copyWide(bytes)),length=b.readUInt32LE();
  check(length<=d.capacity);
  const items=[];
  for (let i=1;i<b.length/4;i++) {
    const v=b.readInt32LE(4*i);
    if (i>length) check(v===0);
    else {
      const kind=record?fields[0][1].type:d.element;
      if (kind==='Bool') check(v===0||v===1);
      const value=kind==='Bool'?Boolean(v):v;
      items.push(record?Object.freeze([d.element,fields[0][0],value]):value);
    }
  }
  return Object.freeze({type:expected,items:Object.freeze(items)});
}
function decodePairs(source,expected,actual,bytes) {
  const data=parse(source).data,d=data.get(expected),form=data.get(d?.element);
  check(actual===expected && d?.kind==='collection' && d.capacity<=8 &&
    form?.kind==='struct' && form.members.size===2);
  const fields=Array.from(form.members);
  check(fields.every(([,m])=>scalar(m.type)));
  const b=Buffer.from(copySixteen(bytes)),count=b.readUInt32LE(),items=[];
  check(count<=d.capacity && b.readUInt32LE(4)===0);
  let cursor=8;
  for (let i=0;i<count;i++) {
    const row=[d.element];
    for (const [name,m] of fields) {
      const n=b.readInt32LE(cursor);
      cursor+=4;
      if (m.type==='Bool') check(n===0 || n===1);
      row.push(name,m.type==='Bool'?Boolean(n):n);
    }
    items.push(Object.freeze(row));
  }
  check(b.subarray(cursor).every(x=>x===0));
  return Object.freeze({type:expected,items:Object.freeze(items)});
}
function decodeNestedMap(source,expected,actual,bytes) {
  const d=parse(source).data.get(expected);
  check(expected===actual && d?.kind==='collection' && d.capacity<=4);
  nestedMap.lower(source);
  const b=Buffer.from(copySixteen(bytes)),count=b.readUInt32LE(),items=[];
  check(count<=d.capacity && b.subarray(4,16).every(x=>x===0));
  for (let i=1;i<=count;i++) items.push(require('./form-nested-layout').decode(
    source,d.element,d.element,b.subarray(16*i,16*i+16)));
  check(b.subarray(16*(count+1)).every(x=>x===0));
  return Object.freeze({type:expected,items:Object.freeze(items)});
}
function decodeMapped(source,expected,actual,bytes) {
  const d=parse(source).data.get(expected);
  if (!scalar(d?.element)) return decodePairs(source,expected,actual,bytes);
  check(expected===actual && d.kind==='collection' && d.capacity<=8);
  const b=Buffer.from(copySixteen(bytes)),count=b.readUInt32LE(),items=[];
  check(count<=d.capacity && b.readUInt32LE(4)===0);
  for (let at=8;at<80;at+=8) {
    const n=b.readInt32LE(at);
    check(b.readUInt32LE(at+4)===0);
    if (at>8*count) check(n===0);
    else {
      if (d.element==='Bool') check(n===0 || n===1);
      items.push(d.element==='Bool'?Boolean(n):n);
    }
  }
  return Object.freeze({type:expected,items:Object.freeze(items)});
}
function decodeState(source,owner,actual,input) {
  const d=parse(source).data.get(owner);
  check(actual===owner && d?.kind==='struct' && d.members.size===2);
  const [[key,field],[label,child]]=d.members;
  check(scalar(field.type));
  const b=Buffer.from(require('./form-layout').copyState(input));
  check(b.subarray(4,16).every(v=>v===0));
  const first=b.readInt32LE();
  if (field.type==='Bool') check(first===0||first===1);
  const items=decode(source,child.type,child.type,b.subarray(16),false,true);
  return Object.freeze({type:owner,fields:Object.freeze([
    Object.freeze([key,field.type==='Bool'?Boolean(first):first]),Object.freeze([label,items])])});
}
module.exports={
  directTextLayout:(s,w)=>build(s,w,'repeat',true,true,'direct'),
  validateDirectText:(s,p)=>checkPlan(s,p,'repeat',true,true,'direct'),
  textLayout:(s,w)=>build(s,w,'repeat',true,true,true),
  validateText:(s,p)=>checkPlan(s,p,'repeat',true,true,true),
  inputLayout:(s,w)=>build(s,w,'repeat',true,true),
  validateInput:(s,p)=>checkPlan(s,p,'repeat',true,true),
  repeatLayout:(s,w)=>build(s,w,'repeat'),validateRepeat:(s,p)=>checkPlan(s,p,'repeat'),
  moduleRepeatLayout:(s,w)=>build(s,w,'repeat',true),
  batchLayout:(s,w)=>build(s,w,'batch'),validateBatch:(s,p)=>checkPlan(s,p,'batch'),decodeState,
  moduleBatchLayout:(s,w)=>build(s,w,'batch',true),
  layout:(s,w)=>build(s,w,false),validate:(s,p)=>checkPlan(s,p,false),decode:(s,t,a,b)=>decode(s,t,a,b),
  nestedMapLayout:(s,w)=>build(s,w,'nestedMap'),validateNestedMap:(s,p)=>checkPlan(s,p,'nestedMap'),decodeNestedMap,
  pairInput3Layout:(s,w)=>build(s,w,'pairMap',false,true,false,3),
  validatePairInput3:(s,p)=>checkPlan(s,p,'pairMap',false,true,false,3),
  pairInput2Layout:(s,w)=>build(s,w,'pairMap',false,true,false,true),
  validatePairInput2:(s,p)=>checkPlan(s,p,'pairMap',false,true,false,true),
  pairInputLayout:(s,w)=>build(s,w,'pairMap',false,true),
  validatePairInput:(s,p)=>checkPlan(s,p,'pairMap',false,true),
  pairMapLayout:(s,w)=>build(s,w,'pairMap'),validatePairMap:(s,p)=>checkPlan(s,p,'pairMap'),decodeMapped,
  pairFilterLayout:(s,w)=>build(s,w,'pairFilter'),validatePairFilter:(s,p)=>checkPlan(s,p,'pairFilter'),
  pairAnyLayout:(s,w)=>build(s,w,'pairAny'),validatePairAny:(s,p)=>checkPlan(s,p,'pairAny'),decodePairs,
  anyLayout:(s,w)=>build(s,w,'any'),validateAny:(s,p)=>checkPlan(s,p,'any'),
  allLayout:(s,w)=>build(s,w,'all'),validateAll:(s,p)=>checkPlan(s,p,'all'),
  sixteenLayout:(s,w)=>build(s,w,'sixteen'),validateSixteen:(s,p)=>checkPlan(s,p,'sixteen'),
  moduleSixteenLayout:(s,w)=>build(s,w,'sixteen',true),
  decodeSixteen:(s,t,a,b)=>decode(s,t,a,b,false,true),
  recordLayout:(s,w)=>build(s,w,'records'),validateRecords:(s,p)=>checkPlan(s,p,'records'),
  moduleRecordLayout:(s,w)=>build(s,w,'records',true),
  decodeRecords:(s,t,a,b)=>decode(s,t,a,b,true),
  mapLayout:(s,w)=>build(s,w,'map'),validateMap:(s,p)=>checkPlan(s,p,'map'),
  moduleMapLayout:(s,w)=>build(s,w,'map',true),
  filterLayout:(s,w)=>build(s,w,'filter'),validateFilter:(s,p)=>checkPlan(s,p,'filter'),
  moduleFilterLayout:(s,w)=>build(s,w,'filter',true),
  moduleFoldLayout:(s,w)=>build(s,w,'fold',true),
  foldLayout:(s,w)=>build(s,w,'fold'),validateFold:(s,p)=>checkPlan(s,p,'fold')
};
