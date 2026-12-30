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
function record(xs,budget,all){
  const out=Buffer.alloc(144);
  out.fill(255,88);
  let spent=0,total=0;
  function charge(n){
    if(spent+n>budget){spent=budget;throw 'Limit';}
    spent+=n;
  }
  function add(x,y){
    const z=x+y;
    if((z|0)!==z) throw 'Overflow';
    return z;
  }
  let result;
  try {
    charge(6);
    for(let i=0;i<xs.length;i+=2){
      charge(xs[i+1]<0?53:51);
      out.writeUInt32LE(i/2+1,8);
      out.writeUInt32LE(Number(xs[i]),16+4*i);
      out.writeInt32LE(xs[i+1],20+4*i);
    }
    if(all){
      let value=true;
      for(let i=0;i<xs.length;i+=2){
        charge(3);
        if(!xs[i]){charge(1);value=false;break;}
        charge(6);
        const d=BigInt(xs[i+1]);
        if(!d)throw 'Division';
        if(42n/d<=0n){value=false;break;}
      }
      out.writeInt32LE(Number(value));result={value,spent};
    }else{
      charge(1);
      for(let i=0;i<xs.length;i+=2){
        charge(3);
        if(xs[i]){charge(6);total=add(total,add(xs[i+1],i/2));}
        else charge(1);
      }
      out.writeInt32LE(total);result={value:total,spent};
    }
  }catch(fault){
    assert(['Overflow','Division','Limit'].includes(fault));
    out.writeUInt16LE(fault==='Overflow'?1:fault==='Division'?2:3,6);
    result={fault,spent};
  }
  out.writeUInt16LE(spent,4);
  return {out,result};
}

module.exports={mapRecord,filterRecord,record};

// Independent receiver-prefix and predicate accounting. Retain the scratch
// image on faults. Scores are mathematical integers until the Int check.
module.exports.anyRecord=function(xs,budget){
  const out=Buffer.alloc(88);
  let spent=0;
  function charge(cost){
    if(spent+cost>budget){spent=budget;throw 'Limit';}
    spent+=cost;
  }
  let result;
  try{
    charge(6);
    for(let i=0;i<xs.length;i+=2){
      charge(xs[i+1]<0?53:51);
      out.writeUInt32LE(1+i/2,8);
      out.writeUInt32LE(Number(xs[i]),16+i*4);
      out.writeInt32LE(xs[i+1],20+i*4);
    }
    let value=false;
    for(let j=0;j<xs.length;j+=2){
      charge(3);
      if(!xs[j]){charge(1);continue;}
      charge(6);
      const x=BigInt(xs[j+1])+BigInt(j/2);
      if(x!==BigInt.asIntN(32,x))throw 'Overflow';
      if(x>0n){value=true;break;}
    }
    out.writeUInt32LE(Number(value));
    result={value,spent};
  }catch(fault){
    assert(fault==='Overflow'||fault==='Limit');
    out.writeUInt16LE(fault==='Overflow'?1:3,6);
    result={fault,spent};
  }
  out.writeUInt16LE(spent,4);
  return {out,result};
};
