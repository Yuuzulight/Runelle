'use strict';
const assert=require('node:assert/strict');
const sha=s=>require('node:crypto').createHash('sha256').update(s).digest('hex');
const min=-2147483648,max=2147483647;
// Keep the input sequences and numeric oracles from the three pinned gates.
function date(y,m,d) {
  const v=new Date(0);
  v.setUTCFullYear(y,m-1,d);
  return v;
}
const encode=v=>512*v.getUTCFullYear()+32*(1+v.getUTCMonth())+v.getUTCDate();
function record(y,m,d,k) {
  const v=date(y,m,d);
  assert(Number.isInteger(y)&&y>=1&&y<=9999&&Number.isInteger(k)&&k>=min&&k<=max);
  assert.equal(v.getUTCFullYear(),y); assert.equal(v.getUTCMonth()+1,m); assert.equal(v.getUTCDate(),d);
  const value=encode(v);
  if (k<37||k>40) return [value,k,-value];
  v.setUTCDate(d+[-1,-7,1,7][k-37]);
  return [value,k,encode(v)];
}
function fixtures() {
  const edges=[];
  for(const y of [1,4,100,400,1582,1600,1900,1999,2000,2024,2100,2400,9999])
    for(let m=1;m<=12;m++) {
      const end=date(y,m+1,0).getUTCDate();
      for(const d of [1,7,8,end-7,end-6,end]) for(const k of [37,38,39,40]) edges.push(record(y,m,d,k));
    }
  for(const k of [min,-1,0,27,36,41,255,max]) edges.push(record(2024,2,29,k));
  for(const invalid of [[1900,2,29,39],[2024,4,31,37],[0,1,1,37],[2024,13,1,37],[2024,1,1,max+1]])
    assert.throws(()=>record(...invalid));
  let state=66051;
  const pick=n=>{state=(Math.imul(1664525,state)+1013904223)>>>0;return Math.floor(state/2**32*n);};
  const mixed=[],crossing=[],ignored=[];
  for(let i=0;i<256;i++) {
    const y=1600+i*3+pick(3),m=1+pick(12),end=date(y,m+1,0).getUTCDate(),k=37+pick(4);
    const d=1+pick(end);
    mixed.push(record(y,m,d,k));
    crossing.push(record(y,m,k<39?1:end,k));
    ignored.push(record(y,m,d,i%8===0?k:[13,27,32,35,36,65,112][pick(7)]));
  }
  for(const rows of [mixed,crossing,ignored]) assert.equal(new Set(rows.map(r=>r[0])).size,256);
  const exterior=[];
  for(const y of [1,4,100,400,1600,1700,1800,1900,1999,2000,2004,2099,2100,2400,9996,9999])
    for(const [m,d] of [[1,1],[2,date(y,3,0).getUTCDate()],[3,1],[12,31]])
      for(const key of [37,38,39,40]) exterior.push(record(y,m,d,key));
  return {edges,mixed,crossing,ignored,exterior};
}
function mana() {
// Mana 1073c9f455085d68dda9c6ab02a371c5208cfbaa
// plugins/video-watch/video-watch.js lines 17-19,44-52.
const MIN_FRAMES=8, MAX_FRAMES=20, HARD_FPS_CEILING=2;
function computeFrameBudget(durationSeconds) {
  const duration = Math.max(0, Number(durationSeconds) || 0);
  if (duration <= 0) return MIN_FRAMES;

  const raw = duration / 5;
  const scaled = Math.max(MIN_FRAMES, Math.min(Math.round(raw), MAX_FRAMES));
  const ceiling = Math.max(1, Math.floor(duration * HARD_FPS_CEILING));
  return Math.min(scaled, ceiling);
}
assert.equal(sha(computeFrameBudget.toString()+'\n'),'efee17342b24e8a3a750fd8597d1a6119551837648b9a8e9d841dc7197bb3d6e');

function bits(d) {
  const buf=Buffer.alloc(8);
  buf.writeDoubleBE(d);
  return buf.readBigUInt64BE();
}
function record(u) {
  const buf=Buffer.alloc(8);
  buf.writeBigUInt64BE(u);
  const d=buf.readDoubleBE(), h=buf.readInt32BE(), l=buf.readInt32BE(4);
  const result=computeFrameBudget(d);
  // Independent mathematical definition in half-second steps.
  let want=8;
  if (d>0) {
    want=1;
    for (let k=2;k<=20;k++) if (d>=(k<=8?k/2:5*k-2.5)) want=k;
  }
  assert.equal(result,want);
  return [h,l,want];
}
const edges=new Set([0n,1n,2n,0xffffffffn,1n<<32n,bits(5),bits(60),bits(3600)]);
for (let k=2;k<=20;k++) {
  const u=bits(k<=8?k/2:5*k-2.5);
  assert.equal(u&0xffffffffn,0n);
  for (const offset of [-2n,-1n,0n,1n,2n,0xffffffffn]) edges.add(u+offset);
}
for (const h of [0,1,0x000fffff,0x00100000,0x7fefffff,0x7ff00000,0x7ff80000,0x7fffffff])
  for (const l of [0,1,0x7fffffff,0x80000000,0xffffffff]) edges.add((BigInt(h)<<32n)|BigInt(l));
for (const u of [...edges]) edges.add(u|(1n<<63n));
for (let i=0n;i<1024n;i++) edges.add(BigInt.asUintN(64,i*0x9e3779b97f4a7c15n));
// Positive durations spread across the changing portion and both caps.
const dynamic=Array.from({length:256},(_,i)=>record(bits((1+(i*17401+971)%120000)/1000)));
assert.equal(new Set(dynamic.map(([h,l])=>h+','+l)).size,256);
return {edges:Array.from(edges,record),dynamic};
}
function aether() {
const K=12582911;
const expected=(x,y)=>Number(BigInt(x>>>0)*BigInt(y>>>0)>=12582912n);
const values=[min,min+1,-2,-1,0,1,2,3,127,128,255,256,1024,3072,4096,K,K+1,K+2,max];
const grid=k=>values.flatMap(a=>values.map(b=>[a,b,expected(a,b,k)]));
const edges=grid(K);
for (let b=256;b<=32768;b+=256) {
  const q=Math.floor(K/b);
  for (const a of [q-1,q,q+1,q+2]) edges.push([a,b,expected(a,b)]);
}
// Index 1 Q4_K projections require positive dimensions and cols % 256 == 0.
const dynamic=Array.from({length:256},(_,i)=>{
  const b=256*(1+(i*37)%64);
  const a=1+((i*7919+6211)%4096);
  return [a,b,expected(a,b)];
});
assert.equal(new Set(dynamic.map(([a,b])=>a+','+b)).size,256);
return {edges,dynamic};
}
// Argos Media::command, see ../calendar/Argos.NOTICE.
function media() {
  const direct=new Map([[37,0],[39,2]]);
  function row(k,f) {
    const active=k===13||k===32;
    return [k,f,active?([0,1,2][f]??1):(direct.get(k)??-1)];
  }
  const edges=[min,-1,0,12,13,14,31,32,33,36,37,38,39,40,max].flatMap(k=>
    [min,-1,0,1,2,3,max].map(f=>row(k,f)));
  let state=0x5347;
  const draw=n=>Math.floor((state=(Math.imul(state,1664525)+1013904223)>>>0)*n/2**32);
  const dynamic=Array.from({length:256},()=>row([13,32,37,39,27,38,40,65][draw(8)],draw(5)-1));
  assert.deepEqual(new Set(dynamic.map(r=>r[2])),new Set([-1,0,1,2]));
  return {edges,dynamic};
}
module.exports={calendar:fixtures,mana,aether,media};
