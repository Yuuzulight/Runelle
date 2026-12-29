"use strict";
// Fixed original synthetic task definitions; no external examples or model output.
const { createHash } = require("node:crypto");
const MIN = -2147483648n, MAX = 2147483647n;
class OracleFault extends Error {}
function checked(x) { if (x < MIN || x > MAX) throw new OracleFault("Overflow"); return x; }
const add = (a,b) => checked(a+b), sub = (a,b) => checked(a-b), mul = (a,b) => checked(a*b);
function div(a,b) { if (b===0n) throw new OracleFault("Division"); return checked(a/b); }
const A = [-5,-4,-3,-2,-1,1,2,3,4,5], D = [-7,-5,-3,-2,-1,2,3,4,5,7];
const signature = (...names) => names.map(n=>({name:n,type:n==="flag"?"Bool":"Int"}));
function family(name,split,params,result,create) { return {name,split,params:signature(...params),result,create}; }
const families = [
 family("offset","dev",["x"],"Int",i=>{const k=A[i];return [ "Add "+k+" to x.", "add(x,"+k+")", x=>add(x,BigInt(k)),[k] ];}),
 family("scale-bias","dev",["x"],"Int",i=>{const m=A[i],b=i-3;return ["Multiply x by "+m+", then add "+b+".","add(mul(x,"+m+"),"+b+")",x=>add(mul(x,BigInt(m)),BigInt(b)),[m,b]];}),
 family("truncate-div","dev",["x"],"Int",i=>{const d=D[i];return ["Divide x by "+d+", truncating toward zero.","div(x,"+d+")",x=>div(x,BigInt(d)),[d]];}),
 family("inclusive-band","dev",["x"],"Bool",i=>{const l=i-8,h=i+3;return ["Return whether x is in ["+l+","+h+"] inclusive.","if lt(x,"+l+") { false } else { not(lt("+h+",x)) }",x=>x>=BigInt(l)&&x<=BigInt(h),[l,h]];}),
 family("select-adjust","dev",["flag","x","y"],"Int",i=>{const k=A[i];return ["If flag, add "+k+" to x; otherwise subtract "+k+" from y.","if flag { add(x,"+k+") } else { sub(y,"+k+") }",(f,x,y)=>f?add(x,BigInt(k)):sub(y,BigInt(k)),[k]];}),
 family("absdiff-plus","dev",["x","y"],"Int",i=>{const k=A[i];return ["Subtract the smaller of x,y from the larger, then add "+k+".","add(if lt(x,y) { sub(y,x) } else { sub(x,y) },"+k+")",(x,y)=>add(x<y?sub(y,x):sub(x,y),BigInt(k)),[k]];}),
 family("piecewise-scale","dev",["x"],"Int",i=>{const k=i-4,m=A[i],b=i+1;return ["If x < "+k+", multiply x by "+m+"; otherwise subtract "+b+" from x.","if lt(x,"+k+") { mul(x,"+m+") } else { sub(x,"+b+") }",x=>x<BigInt(k)?mul(x,BigInt(m)):sub(x,BigInt(b)),[k,m,b]];}),
 family("neq-threshold","dev",["x"],"Bool",i=>{const k=A[i];return ["Return whether x differs from "+k+".","not(eq(x,"+k+"))",x=>x!==BigInt(k),[k]];}),
 family("safe-div","dev",["x","y"],"Int",i=>{const k=A[i];return ["If y is zero return "+k+"; otherwise divide x by y.","if eq(y,0) { "+k+" } else { div(x,y) }",(x,y)=>y===0n?BigInt(k):div(x,y),[k]];}),
 family("bool-select-predicate","dev",["flag","x"],"Bool",i=>{const k=A[i];return ["If flag return x equals "+k+"; otherwise return x < "+k+".","if flag { eq(x,"+k+") } else { lt(x,"+k+") }",(f,x)=>f?x===BigInt(k):x<BigInt(k),[k]];}),
 family("tiered-charge","heldout",["x"],"Int",i=>{const l=i-4,h=i+8,b=i,r=i+1;const calc="add("+b+",mul(sub(";return ["If x < "+l+", return "+b+". Otherwise subtract "+l+" from min(x,"+h+"), multiply by "+r+", then add "+b+".","if lt(x,"+l+") { "+b+" } else { if lt(x,"+h+") { "+calc+"x,"+l+"),"+r+")) } else { "+calc+h+","+l+"),"+r+")) } }",x=>x<BigInt(l)?BigInt(b):add(BigInt(b),mul(sub(x<BigInt(h)?x:BigInt(h),BigInt(l)),BigInt(r))),[l,h,b,r]];}),
 family("clamp","heldout",["x"],"Int",i=>{const l=i-10,h=i+4;return ["Clamp x to ["+l+","+h+"] inclusive.","if lt(x,"+l+") { "+l+" } else { if lt("+h+",x) { "+h+" } else { x } }",x=>x<BigInt(l)?BigInt(l):x>BigInt(h)?BigInt(h):x,[l,h]];}),
 family("remainder","heldout",["x"],"Int",i=>{const d=D[i];return ["Divide x by "+d+", multiply the quotient by "+d+", subtract that product from x.","sub(x,mul(div(x,"+d+"),"+d+"))",x=>sub(x,mul(div(x,BigInt(d)),BigInt(d))),[d]];}),
 family("products-compare","heldout",["x","y","z"],"Bool",i=>{const k=A[i];return ["Multiply x by y first, then z by "+k+"; return whether the first product is smaller.","lt(mul(x,y),mul(z,"+k+"))",(x,y,z)=>mul(x,y)<mul(z,BigInt(k)),[k]];}),
 family("weighted-target","heldout",["x","y"],"Bool",i=>{const a=A[i],b=i+1,k=i-5;return ["Multiply x by "+a+" and y by "+b+", in that order. Add the products; return whether the sum equals "+k+".","eq(add(mul(x,"+a+"),mul(y,"+b+")),"+k+")",(x,y)=>add(mul(x,BigInt(a)),mul(y,BigInt(b)))===BigInt(k),[a,b,k]];}),
 family("xor-predicates","heldout",["x","y"],"Bool",i=>{const k=i-4,m=i+1;return ["Return true exactly when one of x < "+k+" and y < "+m+" holds.","if lt(x,"+k+") { not(lt(y,"+m+")) } else { lt(y,"+m+") }",(x,y)=>(x<BigInt(k))!==(y<BigInt(m)),[k,m]];})
];
const PIN = "fc568f752a98d31c1ed78c643219c28623324f89";
function outcome(fn,args) {
 try {const v=fn(...args.map(x=>typeof x==="boolean"?x:BigInt(x)));return {value:typeof v==="bigint"?Number(checked(v)):v};}
 catch(e){if(e instanceof OracleFault)return {fault:e.message};throw e;}
}
function vectors(params,constants,seed) {
 const publicArgs = [0,2,-3].map((v,i)=>params.map((p,j)=>p.type==="Bool"?i%2===0:v+j));
 const seen=new Set(publicArgs.map(JSON.stringify)), hidden=[];
 const anchors=[-2147483648,2147483647,-2147483647,2147483646,-100,-10,-1,0,1,2,10,99,...constants.flatMap(k=>[k-1,k,k+1])];
 let s=seed|0; const rand=()=>{s^=s<<13;s^=s>>>17;s^=s<<5;return s|0;};
 function push(row){const key=JSON.stringify(row);if(!seen.has(key)&&hidden.length<24){seen.add(key);hidden.push(row);}}
 // Edge pairs exercise checked operations and lazy branches before random coverage.
 for(const pair of [[-2147483648,-1],[0,0],[2147483647,2147483647],[-2147483648,2147483647],[2147483647,-1],[-2147483648,0]]) {
  push(params.map((p,j)=>p.type==="Bool"?true:pair[j%2]));
  if(params.some(p=>p.type==="Bool"))push(params.map((p,j)=>p.type==="Bool"?false:pair[(j-1)%2]));
 }
 for(let i=0;i<anchors.length;i++) push(params.map((p,j)=>p.type==="Bool"?i%2===0:anchors[(i+j*6)%anchors.length]));
 for(let i=0;i<128&&hidden.length<24;i++) push(params.map((p,j)=>p.type==="Bool"?(rand()&1)===1:i%3===0?rand():anchors[(rand()>>>0)%anchors.length]));
 if(hidden.length!==24)throw Error("insufficient vectors");
 return [publicArgs,hidden];
}
function buildManifest(){
 const tasks=families.flatMap((f,fi)=>Array.from({length:10},(_,i)=>{
   const [instruction,expr,fn,constants]=f.create(i),[pub,hid]=vectors(f.params,constants,0x548a3100+fi*100+i);
   const id=f.name+"-"+String(i).padStart(2,"0");
   const sig=f.params.map(p=>p.name+":"+p.type).join(",");
   const samples=rows=>rows.map(args=>({args,expected:outcome(fn,args)}));
   return {id,family:f.name,split:f.split,lineage:f.name+":"+i,params:f.params.map(p=>({...p})),result:f.result,instruction,
    solution:"domain solution\nexport art solve("+sig+") -> "+f.result+" { return "+expr+" }",
    publicExamples:samples(pub),hiddenCases:samples(hid)};
 }));
 return {schema:1,compiler:PIN,seed:0x548a3100,tasks};
}
function manifestDigest(manifest=buildManifest()){return createHash("sha256").update(JSON.stringify(manifest)).digest("hex");}
module.exports={buildManifest,manifestDigest};
