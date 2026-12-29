'use strict';

// Fixed cases chosen after the two emitter commits. The independent
// arithmetic below uses BigInt and propagates fault words before bucketing.
module.exports = function holdout() {
  const min=-2147483648, max=2147483647, overflow=max+1, division=max+2;
  const narrow=z=>BigInt.asIntN(32,z)===z ? Number(z) : overflow;
  const ratio=(a,b)=>b===0 ? division : narrow(BigInt(a)/BigInt(b));
  const bucket=z=>z< -129 ? min : z===127 ? max : z;
  const source=body=>'program fn bucket(z:Int)->Int{return if lt(z,-129) {-2147483648} '+
    'else {if eq(z,127) {2147483647} else {z}}} fn f(a:Int,b:Int)->Int{return '+body+'} return f(0,0)';
  const cases=[
    // Two disjoint proved tails. The middle interval must not divide.
    ['if lt(b,-8) {bucket(div(a,b))} else {if lt(b,9) {a} else {bucket(div(a,b))}}',
      2,(a,b)=>b< -8 || b>=9 ? bucket(ratio(a,b)) : a],
    // A sibling still admits both hazards, including INT_MIN / -1.
    ['if lt(b,17) {if eq(a,b) {a} else {bucket(div(a,b))}} else {bucket(div(a,b))}',
      1,(a,b)=>b<17 && a===b ? a : bucket(ratio(a,b))],
    // The outer comparison is irrelevant. Different paths remove different hazards.
    ['if lt(a,-129) {if eq(b,-1) {127} else {bucket(div(a,b))}} else '+
      '{if lt(b,0) {if eq(b,-1) {a} else {bucket(div(a,b))}} else {b}}',
      1,(a,b)=>a< -129 ? (b===-1?127:bucket(ratio(a,b))) :
        (b>=0?b:b===-1?a:bucket(ratio(a,b)))],
    ['if eq(b,128) {bucket(div(a,b))} else {if lt(b,-129) {bucket(div(a,b))} else {b}}',
      2,(a,b)=>b===128 || b< -129 ? bucket(ratio(a,b)) : b],
    // Supported register decisions with no removable divisor tests.
    ['if lt(a,b) {bucket(div(a,b))} else {bucket(sub(a,b))}',
      0,(a,b)=>bucket(a<b ? ratio(a,b) : narrow(BigInt(a)-BigInt(b)))],
    ['if eq(b,a) {bucket(mul(a,b))} else {bucket(add(a,b))}',
      0,(a,b)=>bucket(narrow(a===b ? BigInt(a)*BigInt(b) : BigInt(a)+BigInt(b)))],
    // Negative counts below denote unsupported shapes requiring the generic object.
    ['if lt(7,b) {bucket(div(a,b))} else {a}',
      -1,(a,b)=>7<b ? bucket(ratio(a,b)) : a],
    ['if lt(b,3) {bucket(div(a,sub(b,1)))} else {b}',
      -1,(a,b)=>b>=3 ? b : b===min ? overflow : bucket(ratio(a,b-1))],
    ['if eq(a,0) {b} else {bucket(div(b,a))}',
      -1,(a,b)=>a===0 ? b : bucket(ratio(b,a))],
    ['if eq(b,1) {a} else {add(bucket(div(a,b)),1)}',
      -1,(a,b)=>{
        if (b===1) return a;
        const q=bucket(ratio(a,b));
        return q>max ? q : narrow(BigInt(q)+1n);
      }],
  ];
  const values=[min,min+1,-46341,-46340,-255,-130,-129,-128,-9,-8,-2,-1,0,
    1,2,3,7,8,9,16,17,126,127,128,129,254,46340,46341,max-1,max];
  return cases.map(([body,removed,answer])=>({
    source:source(body),removed,
    rows:values.flatMap(a=>values.map(b=>[a,b,answer(a,b)])),
  }));
};
