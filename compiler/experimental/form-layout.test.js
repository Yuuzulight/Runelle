'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {lower}=require('./form-ir');
const {layout,validate,decode,result}=require('./form-layout');
const source='program struct A(x:Int,y:Bool) struct B(x:Int,y:Bool) '+
  'struct C(a:Int,b:Int,c:Int,d:Bool) fn f(a:A,b:B)->Bool{return a.y} return f(A(0,true),B(0,false))';
const {plan,encode}=layout(source,lower(source));
const rejects=f=>assert.throws(f,/Invalid form layout/);
test('independent lane layout, nominal identity and owned copies',()=>{
  const values=[-2147483648,true],slot=encode('A',values);
  values.fill(0);
  assert.equal(Buffer.from(slot).toString('hex'),'00000080010000000000000000000000');
  const overlap=new Uint8Array(17);
  overlap.set(slot);
  const saved=decode(source,'A','A',overlap.subarray(0,16));
  overlap.subarray(1).fill(255);
  assert.deepEqual(saved,[-2147483648,true]);
  assert.throws(()=>{saved[0]=0;},TypeError);
  const wide=[-1,2147483647,0,false];
  assert.deepEqual(decode(source,'C','C',encode('C',wide)),wide);
  rejects(()=>decode(source,'A','B',slot));
  rejects(()=>decode(source,'X','X',slot));
  for (const bad of [[1],[true,0],[1,1],[2147483648,false],[-2147483649,true],[1,true,true]])
    rejects(()=>encode('A',bad));
  for (const bad of [slot.slice(1),new Uint8Array(17),new Uint32Array(4),
    new Uint8Array(new SharedArrayBuffer(16))]) rejects(()=>decode(source,'A','A',bad));
  for (let i=4;i<16;i++) {
    const bad=slot.slice(); bad[i]^=2;
    rejects(()=>decode(source,'A','A',bad));
  }
  const large='program struct S(a:Int,b:Int,c:Int,d:Int,e:Int) return 1';
  rejects(()=>layout(large,lower(large)));
});
test('layout and return boundary controls',()=>{
  for (const edit of [
    (r,c)=>c[0][0][1][1]=32,(r,c)=>c[0][0][0][1]=8,(r,c)=>c[0][1]='A',
    (r,c)=>c[0][0][0][0]='B',r=>r[0][1][0][2]=4,r=>r[0][1][1][2]=16,
    r=>r[0][1][1][2]=-4,r=>r[0][1][1][2]=3,r=>r[0][1][0][1]='Bool',
    r=>r[0][1].reverse(),r=>r.pop()
  ]) {
    const p=JSON.parse(plan);
    edit(p[1],p[2]);
    rejects(()=>validate(source,JSON.stringify(p)));
  }
  const b=Buffer.alloc(16);
  for (const [n,ticks] of [[0,0],[2,1],[2147483651,1],[1,11],[2147483650,9],[2147483648,2]]) {
    b.writeBigInt64LE(BigInt(n)); b.writeBigUInt64LE(BigInt(ticks),8);
    rejects(()=>result(b,'Bool',10));
  }
  rejects(()=>result(b,'A',10));
});
