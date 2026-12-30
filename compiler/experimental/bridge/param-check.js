'use strict';
const assert = require('node:assert/strict');

function token(name) {
  let n=0;
  for (const c of name) n=n*32+c.charCodeAt(0)-96;
  return n+256;
}

// Fabricate only fixed test text. Independent positions come from spelling.
// Slots are one based in reverse declaration order. The trace encodes a
// parameter as a negative slot, distinct from a positive local index.
function model(names,source,result,base,pad=false) {
  const local = !!source;
  let text='(';
  const data=[], events=[], life=[], slots=[], stack=[];
  function event(name,look,push) {
    if (push) stack.push(name);
    else assert.equal(stack.pop(),name);
    assert(base+stack.length<=128);
    events.push(base+stack.length,token(name),look.pc,look.token,look.ch,look.pos+1);
  }
  function mark(name,push,position,tok,ch) {
    event(name,{pc:data.length,pos:position,token:tok,ch},push);
  }
  for (const name of names) {
    if (text.length>1) text+=',';
    text+=name;
    for (const push of [true,false]) mark(name,push,text.length,token(name),58);
    text+=':Int';
  }
  text+=')->Int { ';
  data.push(85,72,137,229);
  function load(name,init) {
    text+=name;
    mark(name,true,text.length,token(name),32);
    text+=init ? ' return' : ' }';
    const slot = name==='tmp' ? 1 : names.indexOf(name)-names.length;
    assert(slot===1 ? local && !init : slot<0 && slot>=-names.length);
    slots.push(slot);
    data.push(139,69,slot===1 ? 248 : 8-8*slot);
    mark(name,false,text.length,init ? token('return') : 125,init ? 32 : -1);
  }
  if (local) {
    text+='bind tmp';
    mark('tmp',true,text.length,token('tmp'),61);
    text+='=';
    load(source,true);
    data.push(80);
    mark('tmp',false,text.length,token('return'),32);
    life.push(1,data.length);
  } else text+='return';
  text+=' ';
  load(result,false);
  if (local) {
    data.push(89);
    life.push(0,data.length);
  }
  data.push(93,194,8*names.length,0);
  assert.equal(stack.length,0);
  if (pad) {
    const delta=8193-text.length;
    text=text.padStart(8193);
    for (let i=5;i<events.length;i+=6) events[i]+=delta;
  }
  const record=Buffer.alloc(1872);
  record.set(data);
  for (const [at,values] of [[16,events],[1552,life],[1808,slots]])
    values.forEach((v,i)=>record.writeInt32LE(v,at+4*i));
  return {text,bytes:Buffer.from(data),record};
}

function validate(record,base) {
  assert.equal(record.length,1872);
  const temp=[];
  let count=0;
  for (let at=16;at<1552;at+=24) {
    const name=record.readInt32LE(at+4);
    if (!name) break;
    const depth=record.readInt32LE(at)-base;
    assert(name>=257 && depth>=0 && depth<=2 && base+depth<=128);
    if (depth===temp.length+1) temp.push(name);
    else {
      assert.equal(depth,temp.length-1);
      assert.equal(temp.pop(),name);
    }
    count++;
  }
  assert(!temp.length);
  const local=record[7]===80;
  const end=local ? 16 : 11;
  const n=record[end-2]/8;
  assert(Number.isInteger(n) && n>=1 && n<=4);
  assert.equal(count,2*(n+(local ? 3 : 1)));
  assert.deepEqual([...record.subarray(end-4,end)],[93,194,8*n,0]);
  for (const [i,pc] of (local ? [4,8] : [4]).entries()) {
    const slot=record.readInt32LE(1808+i*4);
    assert((slot<0 && slot>=-n) || (i===1 && slot===1));
    assert.equal(record.readInt8(pc+2),slot===1 ? -8 : 8-8*slot);
  }
}

// Check the complete hosted compiler's caller as data. It evaluates the
// arguments in source order and pushes a full word for each Int.
function program(bytes,args) {
  const start=Buffer.from('41be00020000e900000000','hex');
  start.writeInt32LE(bytes.length,7);
  const pushes=args.map(n=>{
    const b=Buffer.from('b80000000050','hex');
    b.writeInt32LE(n,1);
    return b;
  });
  const call=Buffer.from('41ffce7909b90500000041ff5720e80000000041ffc6c3','hex');
  call.writeInt32LE(-(bytes.length+6*args.length+19),15);
  return Buffer.concat([start,bytes,...pushes,call]);
}

module.exports = function fixtures(compile,interpret) {
  const rows=[];
  function frame(text,base=0,capacity=16,error=false) {
    const wire=Buffer.alloc(8210);
    wire.set([base,capacity,82,78,83,66,1,1,error ? 3 : 0]);
    wire.writeUInt16LE(text.length,10);
    wire.write(text,14,'ascii');
    return wire;
  }
  function positive(names,source,result,pad=false) {
    const args=[-2147483648,17,-3,2147483647].slice(0,names.length);
    const {text,bytes}=model(names,source,result,0,pad);
    assert.deepEqual(interpret(Buffer.from(text)),{status:0,bytes});
    const full=compile(Buffer.from('system art f'+text+' return f('+args.join(',')+')'));
    assert.deepEqual(full,{status:0,bytes:program(bytes,args)});
    for (const base of [0,source ? 126 : 127]) {
      const {record}=model(names,source,result,base,pad);
      validate(record,base);
      rows.push({input:frame(text,base,bytes.length),status:0,bytes:record});
    }
  }
  for (let n=1;n<=4;n++) {
    const names=['a','aa','b','c'].slice(0,n);
    for (const x of names) {
      positive(names,null,x);
      positive(names,x,'tmp');
    }
    positive(names,names[0],names[n-1]);
  }
  positive(['a','b','c','d'],'d','tmp',true);
  const successes=rows.length;
  for (const [at,bad] of [[16,-1],[16,129],[20,1],[6,8],[6,48],[9,0],[9,40],[1808,0],[1808,1],[1808,-5]]) {
    const copy=Buffer.from(rows[0].bytes);
    if (at<16) copy[at]=bad;
    else copy.writeInt32LE(bad,at);
    assert.throws(()=>validate(copy,0),assert.AssertionError);
  }
  function reject(input,status=2) { rows.push({input,status,bytes:Buffer.alloc(0)}); }
  const one=model(['x'],null,'x',0).text;
  const two=model(['x','y'],'x','tmp',0).text;
  for (const text of ['()->Int { return x }','(a:Int,b:Int,c:Int,d:Int,e:Int)->Int{return a}',
    '(x:Int,x:Int)->Int{return x}','(x:Int,y:Int,x:Int)->Int{return y}',
    '(x:Bool)->Int{return x}','(x:Int)->Bool{return x}','(xInt)->Int{return x}',
    '(x:Int,)->Int{return x}','(1:Int)->Int{return x}','(x:Int y:Int)->Int{return y}',
    ...['if','while','return'].map(x=>'('+x+':Int)->Int{return '+x+'}'),
    ...['return y','return x()','return x.a','bind x=x return x','bind a=a return a',
      'bind a=b return a','bind a=x return b','bind a=x bind b=a return b',
      'return 0','return x x','return x} x'].map(s=>'(x:Int)->Int{'+s+'}')]) {
    assert.deepEqual(interpret(Buffer.from(text)),{status:2,bytes:Buffer.alloc(0)},text);
    reject(frame(text));
  }
  for (let i=0;i<two.length;i++) reject(frame(two.slice(0,i)));
  for (let cap=0;cap<16;cap++) reject(frame(two,126,cap));
  reject(frame(two,127));
  reject(frame(one,128));
  reject(frame(one,129));
  reject(frame(one,0,17));
  reject(frame(one.padStart(8194)));
  reject(frame(one,0,16,true),3);
  reject(frame(one+' ',0,10,true));
  reject(frame('(x:Int,x:',0,16,true));
  reject(frame('(x:Int,x',0,16,true),3);
  reject(frame('(x:Int)->Int{return y}',0,16,true),3);
  reject(frame('(x:Int)->Int{return y} ',0,16,true));
  const def='system art f'+one+' return ';
  for (const src of [def+'f()',def+'f(1,2)',def+'x','system art main'+one])
    assert.deepEqual(compile(Buffer.from(src)),{status:2,bytes:Buffer.alloc(0)});
  const failures=rows.length-successes;
  rows.push(...rows.slice(0,successes));
  return {rows,successes:successes*2,failures,validate};
};

module.exports.model = model;
module.exports.program = program;
