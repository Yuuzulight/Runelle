'use strict';
const assert=require('node:assert/strict');
module.exports=function held({compile,pack,check,source}) {
  // Exhaust signed words and nonnegative thresholds at reduced widths.
  let exhaustive=0;
  for(let w=2;w<=7;w++) {
    const n=2**(w-1);
    for(let k=0;k<n;k++) for(let a=-n;a<n;a++) for(let b=-n;b<n;b++) {
      const result=!a||!b?false:a<0||b<0?true:Math.trunc(k/a)<b;
      assert.equal(result,(a<0?a+2*n:a)*(b<0?b+2*n:b)>k);
      exhaustive++;
    }
  }
  // Independent spelling and both operand orders. Include products
  // straddling K, unsigned extremes and values beyond signed 64-bit.
  const min=-2147483648,max=2147483647;
  let qualified=0;
  for(const k of [2,126,129,32768,2147483646,max]) {
    const pairs=[[0,-1],[-1,0],[min,0],[0,min],[-1,-1],[min,-1],[min,min],[max,max]];
    for (const x of [1,2,3,5,7,31,127,255,1023,65535,65536,max]) {
      const y=Math.floor(k/x);
      for (const d of [-1,0,1,2]) pairs.push([x,(y+d)|0],[(y+d)|0,x]);
    }
    const rows=pairs.map(([a,b])=>[a,b,Number(BigInt.asUintN(32,BigInt(a))*BigInt.asUintN(32,BigInt(b))>BigInt(k))]);
    for(const args of ['a:Int,b:Int','b:Int,a:Int']) {
      const s='program fn large('+args+')->Int{return if eq(a,0){0}else{if eq(b,0){0}else{'+
        'if lt(a,0){1}else{if lt(b,0){1}else{if lt(div('+k+',a),b){1}else{0}}}}}} return large(0,0)';
      const buf=pack(s,rows);
      for(const fast of [false,true]) { compile(s,fast,k); check(buf); }
      qualified+=rows.length;
    }
  }
  const overflow=max+1,division=max+2,limit=max+3;
  const body=x=>'program fn large(a:Int,b:Int)->Int{return '+x+'} return large(0,0)';
  const neg=[
    [body('if eq(a,0){0}else{if eq(b,0){0}else{if lt(div(7,a),b){1}else{0}}}'),
      [[-1,-10,0],[1,-1,0],[0,min,0],[1,8,1]]],
    [source.replace('lt(rows,0) {1}','lt(rows,0) {div(-2147483648,rows)}'),
      [[-1,0,0],[-1,2,overflow],[min,2,1],[0,-1,0]]],
    [source.replace('12582911,rows','add(12582911,cols),rows'),
      [[1,max,overflow],[0,max,0],[-1,max,1],[1,0,0]]],
    [body('add(add(a,1),div(b,0))'),[[max,0,overflow],[0,1,division]]],
    [body('add(div(b,0),add(a,1))'),[[max,0,division],[1,max,division]]],
    ['program fn step(x:Int,i:Int)->Int{return add(x,i)} fn large(a:Int,b:Int)->Int{return if eq(a,0){1}else{repeat(a,b,step)}} return large(0,0)',
      [[0,max,1],[-1,max,limit],[3332,0,limit],[3332,max,overflow]]],
  ];
  for(const [s,rows] of neg) {
    const buf=pack(s,rows);
    for(const fast of [false,true]) { compile(s,fast); check(buf); }
  }
  console.error('exhaustive',exhaustive,'held',qualified,'excluded',neg.flatMap(x=>x[1]).length);
};
