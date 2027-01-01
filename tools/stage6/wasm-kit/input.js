'use strict';
// This host grants read access only to a bounded snapshot or frozen guest range. A
// different program requires separate review before admission here.
const {types}=require('node:util');
const {createHash}=require('node:crypto');
const arenaDigest='3432a82869c4435e45edfbe10853c7593aa1c0e3bfdec54ba715b06a74b47fdc';
const weightedDigest='f19cf01522a9cdca2b18f8ecbee9dca6bbe4563ad8628c3499313e0d924354cc';
const prefixDigest='a2820a93b00ed36e6fa54d6ba0369bb2fcfed608999e9f77769849b162b61f50';
const grants=new WeakMap();
const typed=Object.getPrototypeOf(BigInt64Array.prototype);
const len=Object.getOwnPropertyDescriptor(typed,'length').get;
const buffer=Object.getOwnPropertyDescriptor(typed,'buffer').get;
function grantInput(view) {
  if (!types.isBigInt64Array(view) || len.call(view)>4096 ||
      types.isSharedArrayBuffer(buffer.call(view)))
    throw new TypeError('Expected up to 4096 private signed i64 inputs');
  const token=Object.freeze(Object.create(null));
  grants.set(token,new BigInt64Array(view));
  return token;
}
function snapshot(token) {
  const data=grants.get(token);
  if (!data) throw new Error('Missing input grant');
  return data;
}
// Private to these entry points. Callers cannot select a digest,
// provide an import implementation or obtain the instance.
function reviewed(bytes,size,digest) {
  if (!types.isUint8Array(bytes) || len.call(bytes)!==size)
    throw new TypeError('Unexpected module size');
  const copy=new Uint8Array(bytes);
  if (createHash('sha256').update(copy).digest('hex')!==digest)
    throw new Error('Unexpected module digest');
  return new WebAssembly.Module(copy);
}
function openInput(mod,n,read) {
  let calls=0;
  const input_at=i=>{
    if (i!==BigInt(calls) || calls>=n)
      throw new RangeError('Input grant exceeded');
    return read(calls++);
  };
  const instance=new WebAssembly.Instance(mod,{runelle:{input_at}});
  function finish() {
    if (calls!==n) throw new Error('Incomplete reads');
  }
  return {api:instance.exports,finish};
}
function weightedSum(bytes,token) {
  const data=snapshot(token);
  const {api,finish}=openInput(reviewed(bytes,480,weightedDigest),data.length,i=>data[i]);
  const result=api.weighted_sum(BigInt(data.length));
  finish();
  return result;
}

const resizable=Object.getOwnPropertyDescriptor(ArrayBuffer.prototype,'resizable').get;
const detached=Object.getOwnPropertyDescriptor(ArrayBuffer.prototype,'detached').get;
function prefixSums(bytes,token,out) {
  const data=snapshot(token);
  if (!types.isBigInt64Array(out) || len.call(out)!==data.length ||
      types.isSharedArrayBuffer(buffer.call(out)) || resizable.call(buffer.call(out)) ||
      detached.call(buffer.call(out)))
    throw new TypeError('Expected exact fixed private BigInt64Array output');
  const {api,finish}=openInput(reviewed(bytes,2381,prefixDigest),data.length,i=>data[i]);
  const staged=new BigInt64Array(data.length);
  let total=0n;
  for (let start=0; start<data.length; start+=126) {
    const n=Math.min(126,data.length-start);
    const h=api.arena_alloc(BigInt(n));
    if (!h) throw new Error('Arena exhausted');
    try {
      const carry=api.prefix_block(h,BigInt(start),total);
      for (let i=0; i<n; i++) {
        // Compare before narrowing. BigInt supplies an exact, nonwrapping oracle.
        total+=data[start+i];
        const value=api.arena_load(h,BigInt(i));
        if (value!==total) throw new Error('Prefix mismatch');
        staged[start+i]=value;
      }
      if (carry!==total) throw new Error('Carry mismatch');
    } finally {
      api.arena_release(h);
    }
  }
  finish();
  typed.set.call(out,staged);
}


// The synchronous host body gets operations, never raw Wasm exports. The
// consumer reads one frozen range through a private, sequential import.
function withHeap(arenaBytes,weightedBytes,body) {
  const arena=reviewed(arenaBytes,1968,arenaDigest);
  const consumer=reviewed(weightedBytes,480,weightedDigest);
  let heap=new WebAssembly.Instance(arena).exports;
  const blocks=new Map(), reads=new Map();
  const token=()=>Object.freeze(Object.create(null));
  function live() {
    if (!heap) throw new Error('Heap scope closed');
  }
  function lookup(table,key) {
    live();
    if (!table.has(key)) throw new Error('Invalid or expired token');
    return table.get(key);
  }
  function range(i,n,limit) {
    if (typeof i!=='bigint' || typeof n!=='bigint' || i<0n || n<1n || i+n>limit)
      throw new RangeError('Invalid heap range');
  }
  function alloc(n) {
    live();
    range(0n,n,126n);
    const h=heap.arena_alloc(n);
    if (!h) throw new Error('Arena exhausted');
    const key=token();
    blocks.set(key,{h,n,grant:null});
    return key;
  }
  function store(key,i,value) {
    const block=lookup(blocks,key);
    if (block.grant) throw new Error('Block frozen');
    range(i,1n,block.n);
    if (typeof value!=='bigint' || BigInt.asIntN(64,value)!==value)
      throw new RangeError('Expected signed i64');
    heap.arena_store(block.h,i,value);
  }
  function load(key,i) {
    const block=lookup(blocks,key);
    range(i,1n,block.n);
    return heap.arena_load(block.h,i);
  }
  function grant(key,start,n) {
    const block=lookup(blocks,key);
    range(start,n,block.n);
    if (block.grant) throw new Error('Block frozen');
    block.grant=token();
    reads.set(block.grant,{block,start,n});
    return block.grant;
  }
  function revoke(key) {
    lookup(reads,key).block.grant=null;
    reads.delete(key);
  }
  function release(key) {
    const block=lookup(blocks,key);
    if (block.grant) revoke(block.grant);
    heap.arena_release(block.h);
    blocks.delete(key);
  }
  function weighted(key) {
    const {block,start,n}=lookup(reads,key);
    const {api,finish}=openInput(consumer,Number(n),i=>heap.arena_load(block.h,start+BigInt(i)));
    const result=api.weighted_sum(n);
    finish();
    return result;
  }
  try {
    return body(Object.freeze({alloc,store,load,grant,revoke,release,weighted}));
  } finally {
    try {
      for (const key of blocks.keys()) release(key);
    } finally {
      heap=null;
      blocks.clear();
      reads.clear();
    }
  }
}
module.exports={grantInput,weightedSum,prefixSums,withHeap};
