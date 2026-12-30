'use strict';
const {createHash}=require('node:crypto');
const {isProxy}=require('node:util').types;
const {Fault}=require('../../../runelle/check');
const {compileModules,compilePairModules}=require('../linux-x64');

// One compiler instance and private target. No persisted or shared entries.
const fixed={target:'linux-x64',profile:'checked-graph-v1',fuel:10000,
  toolchain:'runelle-direct-elf-v1/node-'+process.versions.node};
const pair=Object.freeze({...fixed,abi:'pairi32'});
const closed=Object.freeze({...fixed,abi:'execute'});
const limit=128*1024;

function data(obj,key) {
  const d=Object.getOwnPropertyDescriptor(obj,key);
  if(!d||!Object.hasOwn(d,'value')) throw new Error('Data field required');
  return d.value;
}
function record(obj,keys) {
  if(!obj||typeof obj!=='object'||isProxy(obj)||Object.getPrototypeOf(obj)!==Object.prototype||
      Reflect.ownKeys(obj).length!==keys.length) throw new Error('Invalid record');
  return keys.map(k=>data(obj,k));
}
function array(xs,max) {
  if(isProxy(xs)||!Array.isArray(xs)||Object.getPrototypeOf(xs)!==Array.prototype)
    throw new Error('Invalid array');
  if(xs.length<1||xs.length>max) throw new Fault('ModuleLimit');
  if(Reflect.ownKeys(xs).length!==xs.length+1) throw new Error('Invalid array');
  return Array.from({length:xs.length},(_,i)=>data(xs,i));
}
function snapshot(request) {
  const [entry,libs]=record(request,['entry','libraries']);
  const libraries=array(libs,16);
  let total=0;
  for(const s of [entry,...libraries]) {
    if(typeof s!=='string'||s.length>8192) throw new Fault('Source');
    total+=s.length;
    if(total>32768) throw new Fault('ModuleLimit');
  }
  return {entry,libraries};
}
// A single exact key covers the selected root and the entire ordered
// dependency closure. Encode code units directly, including lone surrogates.
function frame(fields) {
  const bytes=Buffer.alloc(fields.reduce((n,s)=>n+4+2*s.length,0));
  let p=0;
  for(const s of fields) {
    p=bytes.writeUInt32LE(s.length,p);
    p+=bytes.write(s,p,2*s.length,'utf16le');
  }
  if(p!==bytes.length) throw new Error('Incomplete key');
  return bytes;
}
function createGraphSession(config) {
  if(arguments.length!==1) throw new Error('Invalid session arguments');
  const keys=Object.keys(pair);
  const values=record(config,keys);
  const selected=values.at(-1)==='pairi32'?pair:closed;
  if(!values.every((v,i)=>v===selected[keys[i]])) throw new Error('Unsupported configuration');
  const build=selected===pair?compilePairModules:compileModules;
  const header=values.map(String);
  let previous=new Map(),busy=false;
  return function rebuild(requests) {
    if(arguments.length!==1) throw new Error('Invalid session arguments');
    if(busy) throw new Error('Busy session');
    busy=true;
    try {
      const input=array(requests,8).map(snapshot);
      const next=new Map(),output=[];
      let free=limit;
      for(const {entry,libraries} of input) {
        const key=frame([...header,entry,...libraries]);
        const id=createHash('sha256').update(key).digest('hex');
        const candidate=next.get(id)||previous.get(id);
        // Hashes index the map only. Every byte must match the inputs
        // of a previously successful checked compile, or recompile.
        const value=candidate&&candidate.key.equals(key)?candidate.value:
          build(entry,libraries,selected.target);
        const cost=key.length+value.object.length+64;
        if(!next.has(id)&&cost<=free) {
          next.set(id,{key,value});
          free-=cost;
        }
        const object=Buffer.alloc(value.object.length);
        value.object.copy(object);
        output.push({object,type:value.type});
      }
      previous=next;
      return output;
    } finally {busy=false;}
  };
}
module.exports={createGraphSession,pair,closed};
