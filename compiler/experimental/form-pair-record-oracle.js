'use strict';
const assert=require('node:assert/strict');
function mapRecord(xs,budget,wide=false){
  const out=Buffer.alloc(144),n=xs.length/2,scores=[];
  out.fill(255,88);
  let spent=0,result;
  function charge(visits){
    if(spent+visits>budget){spent=budget;throw 'Limit';}
    spent+=visits;
  }
  function checked(v){
    if(v!==BigInt.asIntN(32,v))throw 'Overflow';
    return v;
  }
  try{
    if(wide){
      charge(7);
      for(let i=0;i<n;i++)charge(xs[i*2+1]<0?53:51);
    }else{
      charge(6); // total call, map, rows call, count byte and its two operands
      charge(4); // first condition
      if(n)charge(4);
      charge(1); // empty constructor
      for(let i=0;i<n;i++)charge(46+(xs[i*2+1]<0?2:0));
    }
    for(let i=0;i<n;i++){
      charge(3);
      const active=xs[i*2];
      charge(active?4:1);
      const score=active?checked(BigInt(xs[i*2+1])+BigInt(i)):0n;
      scores.push(score);
      out.writeInt32LE(Number(score),16+8*i);
      out.writeUInt32LE(scores.length,8);
    }
    let value;
    if(wide){
      charge(1);
      let sum=0n;
      for(const score of scores){charge(3);sum=checked(sum+score);}
      value=Number(sum);
    }else{
      charge(5);
      if(n)charge(5);
      charge([1,3,7][n]);
      value=Number(checked(scores.reduce((a,b)=>a+b,0n)));
    }
    result={value,spent};
    out.writeInt32LE(value);
  }catch(fault){
    assert(['Limit','Overflow'].includes(fault));
    out.writeUInt16LE(fault==='Overflow'?1:3,6);
    result={fault,spent};
  }
  out.writeUInt16LE(spent,4);
  return {out,result};
}
function filterRecord(xs,budget){
  const out=Buffer.alloc(144),kept=[];
  out.fill(255,88);
  let spent=0,result;
  function visit(k){
    spent+=k;
    if(spent>budget){spent=budget;throw 'Limit';}
  }
  function checked(x){
    if(x!==BigInt.asIntN(32,x))throw 'Overflow';
    return x;
  }
  try{
    visit(7);
    for(let j=1;j<xs.length;j+=2)visit(xs[j]<0?53:51);
    for(let j=0;j<xs.length;j+=2){
      visit(3);
      if(!xs[j]){visit(1);continue;}
      visit(6);
      if(checked(BigInt(xs[j+1])+BigInt(j/2))<=0n)continue;
      const dst=16+kept.length*8;
      out.writeUInt32LE(1,dst);
      out.writeInt32LE(xs[j+1],dst+4);
      kept.push(BigInt(xs[j+1]));
      out.writeUInt32LE(kept.length,8);
    }
    visit(1);
    let sum=0n;
    for(const x of kept){visit(4);sum=checked(sum+x);}
    result={value:Number(sum),spent};
    out.writeInt32LE(result.value);
  }catch(fault){
    assert(['Limit','Overflow'].includes(fault));
    out.writeUInt16LE(fault==='Overflow'?1:3,6);
    result={fault,spent};
  }
  out.writeUInt16LE(spent,4);
  return {out,result};
}
module.exports={mapRecord,filterRecord};
