'use strict';
const assert=require('node:assert/strict');
const {decode}=require('./hosted');
const fs=require('node:fs');
const {join}=require('node:path');

function words(...ns) {
  const out=Buffer.alloc(4*ns.length);
  ns.forEach((n,i)=>out.writeInt32LE(n,i*4));
  return out;
}
const pack=tags=>tags.reduce((word,tag)=>word*64+tag,0)*8+tags.length;
const magic=0x31474953;
const frame=(sp,name,types,f,g)=>words(magic,sp,name,types,pack(f),pack(g),3,0);

// Model a resolved declaration snapshot. PC fields are opaque data.
// No native address or cell selector is supplied by the frame.
function model(input,push=false) {
  assert.equal(input.length,32);
  const [version,sp,key,types,f,g,ready,unused]=Array.from({length:8},(_,i)=>input.readInt32LE(4*i));
  if (push) {
    assert.deepEqual([version,ready,unused>>>16],[0x32474953,3,0]);
    assert(input[28]<=types && input[29]<=types);
  } else assert.deepEqual([version,ready,unused],[magic,3,0]);
  assert(sp>=1 && sp<=128 && types>=0 && types<=32 && [262,263,264].includes(key));
  for (const packed of [f,g]) {
    assert(packed>=0 && packed%8<=4);
    let rest=Math.floor(packed/8);
    for (let i=0;i<packed%8;i++) {
      assert(rest%64<=types);
      rest=Math.floor(rest/64);
    }
    assert.equal(rest,0);
  }
  assert(key!==264,'lookup miss');
  const index=key-262,packed=[f,g][index],pc=[11,22][index]+input[28+index]*16777216;
  const top=99+sp,arity=packed%8,tags=Math.floor(packed/8);
  const events=[7,sp,top,key,-12,key,-13,0,-10,0];
  if (index) events.push(10,0,11,2,10,0,300,262,12,key,10,0,-10,1);
  events.push(10,index,11,2,10,index,300+index,key,12,key,
    10,index,1400+index,pc,-13,pc,10,index,2500+index,packed,-65,packed,
    65,packed,-83,arity,11,2,-10,2,10,2,11,2,13,pc,7,sp,65,packed,-top,tags);
  if (push) {
    let depth=sp;
    for (const [cell,value] of [[13,pc],[83,arity]]) {
      events.push(cell,value,-8,value,7,depth);
      assert(depth<128,'push capacity');
      events.push(7,depth,8,value,-(100+depth),value,7,depth,-7,depth+1);
      depth++;
    }
  }
  return words(...events);
}

// Use the actual packing statements with synthetic, already resolved
// formal tags. The stale signature is deliberately different on entry.
function hosted(compile,lines,sp,name,pairs,input=null) {
  const src=[...lines.slice(0,2),lines[71],lines[77],...lines.slice(109,122),
    ...(input ? lines.slice(72,77) : []),
    'art main()->Int {','put(65,1234567)',`put(7,${sp}) put(${99+sp},${name})`];
  for (const [i,tags] of pairs.entries()) {
    src.push(`put(${300+i},${262+i}) put(${1400+i},${11+11*i}) put(11,${i+1})`,
      'put(70,0)',`put(80,${tags.length})`);
    if (input) src.push(`put(63,${input[28+i]})`,lines[462]);
    for (const tag of tags) src.push(`put(63,${tag})`,lines[417]);
    src.push(lines[429].trim().replace(/^return /,''));
  }
  src.push(...lines.slice(308,input ? 313 : 311));
  const index=name-262;
  if (input && index<2 && sp<=126) {
    const descriptor=11*(index+1)+input[28+index]*16777216;
    for (const [i,value] of [Math.floor(pack(pairs[index])/8),descriptor,pairs[index].length].entries())
      src.push(`if eq(get(${99+sp+i}),${value}) {} else { bad() }`);
  }
  src.push(input ? 'return get(7) }' : `return get(${99+sp}) }`);
  const raw=compile(Buffer.from(src.join('\n')));
  assert.equal(raw.status,0);
  const expected=name===264 || (input && sp>126) ? 2 : input ? sp+2 : Math.floor(pack(pairs[name-262])/8);
  assert.deepEqual(decode(raw.bytes,true)(Buffer.alloc(0)),{status:expected,bytes:Buffer.alloc(0)});
}

module.exports=function fixtures(compile,mode) {
  const push=mode===true;
  function snapshot(sp,name,types,f,g) {
    const input=frame(sp,name,types,f,g);
    if (push) {
      input.writeUInt32LE(0x32474953);
      input[28]=types;
      input[29]=Math.min(types,1);
    }
    return input;
  }
  const src=fs.readFileSync(join(__dirname,'../../../bootstrap/compiler.runelle'));
  assert.equal(require('node:crypto').createHash('sha256').update(src).digest('hex'),
    '17f5cf7425a112e4391dccf6927462a849cc42d6a42815cb01d408a691f3c26a');
  const lines=src.toString().split('\n');
  const rows=[],allowed=new Set();
  const validate=bytes=>assert(allowed.has(bytes.toString('hex')));
  for (const [types,f,g] of [
    [0,[],[0]],[0,[0,0],[0,0,0,0]],[1,[1],[0,1]],
    [2,[1,2],[2,0,1]],[32,[32,0,1,31],[1,2,3,32]],[32,[32,32,32,32],[]],
  ]) for (const sp of (push ? [1,2,125,126] : [1,2,127,128])) for (const name of [262,263]) {
    const input=snapshot(sp,name,types,f,g),bytes=model(input,push);
    hosted(compile,lines,sp,name,[f,g],push ? input : null);
    allowed.add(bytes.toString('hex'));
    rows.push({input,bytes,status:0});
  }
  const count=rows.length;
  const reject=input=>{
    assert.throws(()=>model(input,push),assert.AssertionError);
    rows.push({input,status:2,bytes:Buffer.alloc(0)});
  };
  for (const sp of [1,128]) {
    const input=snapshot(sp,264,2,[1],[2]);
    hosted(compile,lines,sp,264,[[1],[2]],push ? input : null);
    reject(input);
  }
  if (push) for (const sp of [127,128]) for (const name of [262,263]) {
    const input=snapshot(sp,name,2,[1],[]);
    hosted(compile,lines,sp,name,[[1],[]],input);
    reject(input);
  }
  const sample=snapshot(push ? 126 : 128,263,2,[1,2],[2,0,1]);
  for (let i=0;i<32;i++) reject(sample.subarray(0,i));
  reject(Buffer.concat([sample,Buffer.of(0)]));
  for (const [i,bad] of [
    [0,push ? [0,magic,magic+1] : [0,magic+1]],[1,[-1,0,129,2147483647]],[2,[0,261,265]],
    [3,[-1,1,33]],[4,[-1,5,6,7,8,25,505,1<<27]],[5,[-1,5,6,7,8,25,505,1<<27]],
    [6,[0,1,2,4]],[7,push ? [3,768,65536,-1] : [1,65,-1]],
  ]) for (const v of bad) {
    const input=Buffer.from(sample);
    input.writeInt32LE(v,i*4);
    reject(input);
  }
  const bytes=model(sample,push);
  validate(bytes);
  const entries=Array.from({length:bytes.length/8},(_,i)=>bytes.subarray(i*8,i*8+8));
  let damaged=0;
  for (let i=0;i<entries.length;i++) {
    const missing=entries.slice(); missing.splice(i,1);
    assert.throws(()=>validate(Buffer.concat(missing)),assert.AssertionError);
    damaged++;
    if (i && !entries[i].equals(entries[i-1])) {
      const swapped=entries.slice(); swapped.splice(i-1,2,entries[i],entries[i-1]);
      assert.throws(()=>validate(Buffer.concat(swapped)),assert.AssertionError);
      damaged++;
    }
  }
  const failures=rows.length-count;
  rows.push(...rows.slice(0,count));
  console.log(count+(push ? 6 : 2),push ? 'hosted push controls and' : 'hosted signature controls and',damaged,'unexecuted trace mutations');
  return {rows,validate,successes:2*count,failures};
};
