'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {assemble,reference,validate:checkArgs,faults} = require('./args-check').oracles;

const token=name=>[...name].reduce((n,c)=>32*n+c.charCodeAt(0)-96,0)+256;

// Independent grammar for the fixed declarations. Retain absolute source
// positions. Resolve the initializer before extending the new frame.
function parse(text) {
  const tokens=[...text.matchAll(/[a-z]+|Int|\d+|[^ \t\r\n]/g)];
  let i=0;
  const peek=()=>tokens[i]?.[0];
  function take(s) { assert.equal(peek(),s); i++; }
  function name() {
    const s=peek();
    assert.match(s||'',/^[a-z]{1,6}$/);
    assert(!['if','while','return'].includes(s));
    i++;
    return s;
  }
  function formal() { const n=name(); take(':'); take('Int'); return n; }
  function header(id,n) {
    take('art'); take(id); take('(');
    const names=[formal()];
    if (n===2) { take(','); names.push(formal()); }
    assert.equal(new Set(names).size,n);
    for (const t of [')','-','>','Int','{']) take(t);
    return names;
  }
  take('system');
  const [a,b]=header('f',2);
  take('return');
  const result=name();
  assert([a,b].includes(result));
  take('}');
  const [x]=header('g',1);
  take('bind');
  const y=name();
  assert.notEqual(y,x);
  take('=');
  take(x);
  const published=tokens[i].index+'return'.length+1;
  take('return'); take('f'); take('(');
  const args=[],trace=[];
  for (const sep of [',',')']) {
    const add=peek()==='add' && tokens[i+1]?.[0]==='(';
    if (add) { take('add'); take('('); }
    const n=name();
    assert(n===x || n===y);
    const arg=[n===x ? 'x' : 'y'];
    if (add) {
      take(',');
      const negative=peek()==='-';
      if (negative) take('-');
      assert.match(peek()||'',/^\d+$/);
      const k=(negative ? -1 : 1)*Number(peek());
      assert(k>=-2147483648 && k<=2147483647);
      arg.push(k);
      i++;
      take(')');
    }
    args.push(arg);
    const pos=tokens[i].index+1;
    take(sep);
    trace.push([token(n),pos+1,text.charCodeAt(pos)]);
  }
  take('}'); take('return'); take('0');
  assert.equal(i,tokens.length);
  return {args,trace,second:result===b,scope:[a,b,x,y,result,x].map(token),published};
}

function model(text) {
  const {args,trace,second,scope,published}=parse(text);
  const {record:original,full}=reference(args,false);
  if (second) full[17]=16;
  const bytes=full.subarray(11,-6);
  const record=Buffer.alloc(178);
  record.set(bytes);
  original.copy(record,98,79);
  trace.forEach(([id,count,ch],j)=>{
    const at=98+24*j;
    record.writeInt32LE(id,at);
    record.writeInt32LE(count,at+12);
    record.writeInt32LE(ch,at+20);
  });
  [...scope,published,11+bytes.length-4].forEach((v,i)=>record.writeInt32LE(v,146+4*i));
  return {args,second,bytes,full,record};
}

function validate(record,base) {
  assert.equal(record.length,178);
  const [a,b,x,y,result,init,published,release]=Array.from({length:8},(_,i)=>record.readInt32LE(146+4*i));
  assert([a,b,x,y].every(n=>n>=257));
  assert(a!==b && x!==y && init===x && (result===a || result===b));
  const head=Buffer.from('554889e58b45185dc21000554889e58b451050','hex');
  if (result===b) head[6]=16;
  assert.deepEqual(record.subarray(0,19),head);
  assert(published>0 && published<record.readInt32LE(110));
  assert.equal(release,record.readInt32LE(130)+23);
  const suffix=Buffer.from(record.subarray(19,146));
  for (const at of [79,103]) {
    const id=suffix.readInt32LE(at);
    assert(id===x || id===y);
    suffix.writeInt32LE(id===x ? 280 : 281,at);
  }
  checkArgs(suffix,base);
  return suffix;
}

module.exports=function fixtures(compile,interpret,entry=null) {
  const capacity=entry ? 115 : 109;
  const verify=entry ? (record,base)=>entry.validate(record,base,validate) : validate;
  const rows=[];
  function frame(text,base=0,cap=capacity,error=false) {
    const wire=Buffer.alloc(8210);
    wire.set([base,cap,82,78,83,66,1,1,error ? 3 : 0]);
    wire.writeUInt16LE(text.length,10);
    wire.write(text,14,'ascii');
    return wire;
  }
  const cwd=fs.mkdtempSync('/tmp/runelle-decl-');
  const sample='system art f(a:Int,b:Int)->Int { return a } art g(x:Int)->Int { bind y=x return f(add(x,1),add(y,-2)) } return 0';
  try {
    function positive(text) {
      const {args,second,bytes,full,record}=model(text);
      assert.deepEqual(compile(Buffer.from(text)),{status:0,bytes:full});
      assert.deepEqual(interpret(Buffer.from(text)),{status:0,bytes:entry ? full : bytes});
      assert.deepEqual(assemble(cwd,args,second),full);
      faults(validate(record,0),args,second,record[6]);
      const expected=entry ? entry.image(cwd,text,full,record) : record;
      const limit=args.every(a=>a.length===1) ? 124 : 123;
      for (const base of [0,limit])
        rows.push({input:frame(text,base,entry ? full.length : 11+bytes.length),status:0,bytes:expected});
    }
    for (const [a,b,x,y] of [['a','b','x','y'],['x','y','y','x'],['aa','bb','aa','tmp'],
      ['alpha','beta','input','local'],['z','a','zzzzzz','a']]) {
      for (const result of [a,b]) {
        const begin='system art f('+a+':Int,'+b+':Int)->Int { return '+result+' } art g('+x+':Int)->Int { bind '+y+'='+x+' return f(';
        for (const pair of [x+','+y,y+', '+x,'add('+x+',1),add('+y+',-2)',
          'add('+y+',-2147483648),'+x,y+',add('+x+',2147483647)'])
          positive(begin+pair+') } return 0');
      }
    }
    positive(sample.replace('y,-2','y,2'));
    positive(sample.padStart(8193));
  } finally { fs.rmSync(cwd,{recursive:true,force:true}); }
  const successes=rows.length;
  if (entry) entry.corrupt(rows,verify);
  else for (const pos of [0,6,9,17,18,21,29,39,42,98,122,146,154,162,166,170,174]) {
    const copy=Buffer.from(rows[0].bytes);
    copy.writeInt32LE(0,pos);
    assert.throws(()=>validate(copy,0),assert.AssertionError);
  }
  const reject=(input,status=2)=>rows.push({input,status,bytes:Buffer.alloc(0)});
  // Mark shared errors explicitly. Some exclusions are private profile limits.
  for (const [from,to,shared] of [['art f','art h'],['art g','art f',true],['art g','art h'],
    ['a:Int,b:Int','a:Int'],['b:Int','a:Int',true],['b:Int','b:Int,c:Int'],['a:Int','a:Bool',true],
    ['return a','return z',true],['x:Int','x:Int,z:Int'],['x:Int',''],['x:Int','x:Bool'],
    ['x:Int','while:Int'],['bind y=x','bind x=x',true],['bind y=x','bind if=x',true],
    ['bind y=x','bind y=y',true],['bind y=x','bind y=b',true],['bind y=x','bind y=x bind z=y'],
    ['bind y=x','',true],['return f','return g'],['return f','return h'],['add(x,1)','b',true],
    ['add(x,1)','eq(x,1)',true],['add(x,1)','f(x,y)'],['add(x,1)','add(x,2147483648)',true],
    ['add(y,-2)','add(y,-2147483649)',true],[',add(y,-2)','',true],['add(y,-2)','y,x',true],
    ['return 0','return 1'],['return 0','return 00'],['return 0','return 0 x']]) {
    const text=sample.replace(from,to);
    assert.throws(()=>parse(text),assert.AssertionError,text);
    assert.deepEqual(interpret(Buffer.from(text)),{status:2,bytes:Buffer.alloc(0)},text);
    if (shared)
      assert.deepEqual(compile(Buffer.from(text)),{status:2,bytes:Buffer.alloc(0)},text);
    reject(frame(text));
  }
  for (let cap=0;cap<capacity;cap++) reject(frame(sample,123,cap));
  for (let i=0;i<sample.length;i++) reject(frame(sample.slice(0,i)));
  for (const base of [124,125,126,127,128,129]) reject(frame(sample,base));
  reject(frame(sample,0,capacity+1));
  reject(frame(sample.padStart(8194)));
  for (const [partial,status] of [[sample,3],[sample.split('y=x')[0]+'y=y return ',2],
    [sample.split('x,1')[0]+'x,2147483648',2],[sample.split('x,1')[0]+'x,2147483647',3],
    [sample.split('x,1')[0]+'x,1),add(y,-2147483649',2]]) reject(frame(partial,0,capacity,true),status);
  if (entry) entry.boundaries(sample,frame,reject);
  const failures=rows.length-successes;
  rows.push(...rows.slice(0,successes));
  return {rows,successes:successes*2,failures,validate:verify};
};
module.exports.oracles={model,validate};
