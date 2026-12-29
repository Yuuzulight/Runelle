'use strict';
// Trusted test inputs only. Field expressions and selected lanes are also
// used by the independent assembly witness and the BigInt slot model.
const cases=[{
  source:'system form Catalyst(potency:Int, stability:Int) return generate Catalyst(250,60).potency',
  name:'Catalyst',values:[250,60],lane:0
}];
function fixture(values,lane){
  const members=values.map((x,i)=>'f'+i+':'+(typeof x==='boolean'?'Bool':'Int')).join(',');
  const args=values.map(x=>Array.isArray(x)?x[0]+'('+x[1]+','+x[2]+')':String(x)).join(',');
  cases.push({source:'program struct Rune('+members+') return Rune('+args+').f'+lane,
    name:'Rune',values,lane});
}
const min=-2147483648,max=2147483647,ov=['add',max,1],bad=['div',7,0];
for(let i=0;i<4;i++){
  fixture([min,false,max,true],i);
  fixture([['div',-7,2],['mul',-9,3],['sub',max,1],['add',min,1]],i);
}
fixture([true],0);
fixture([12,false,-1],1);
fixture([['div',min,1]],0);
fixture([['div',min,-1],true],1);
fixture([['sub',min,1],false],0);
fixture([['mul',min,min],true],0);
fixture([42,bad,ov],0);
fixture([42,ov,bad],0);
fixture([ov,bad],1);
fixture([bad,ov],1);
fixture([false,true,5,bad],2);
module.exports=cases;
