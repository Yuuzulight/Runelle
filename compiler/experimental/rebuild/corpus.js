'use strict';
// Four pinned sources and twelve closed compiler stress fixtures. No execution.
const {fixture}=require('../cross/build');
const pair=body=>'program fn key(x:Int,y:Int)->Int{return '+body+'} return key(0,0)';
function tree(lo,hi) {
  if(hi-lo===1) return String(lo*3-172);
  const m=(lo+hi)>>1;
  return 'if lt(x,'+m+') {'+tree(lo,m)+'} else {'+tree(m,hi)+'}';
}
function chain(n) {
  let s='program fn f0(a:Int)->Int{return mul(a,3)} ';
  for(let i=1;i<=n;i++) s+='fn f'+i+'(a:Int)->Int{return add(f'+(i-1)+'(a),'+i+')} ';
  return s+'fn key(x:Int,y:Int)->Int{return sub(f'+n+'(x),y)} return key(0,0)';
}
function series(n) {
  const terms=Array.from({length:n},(_,i)=>'mul('+(i%2?'y':'x')+','+(i+1)+')');
  while(terms.length>1) terms.push('add('+terms.shift()+','+terms.shift()+')');
  return pair(terms[0]);
}
const cases=[
  ['calendar',fixture('calendar').source,'lt(k,37)','lt(k,36)'],
  ['mana',fixture('mana').source,'lt(h,0) {8}','lt(h,0) {7}'],
  ['aether',fixture('aether').source,'12582911','12582912'],
  ['media',fixture('media').source,'eq(k,37)','eq(k,38)'],
  ['delta',pair('sub(x,y)'),'sub','add'],
  ['quotient',pair('div(add(x,3),sub(y,1))'),'x,3','x,4'],
  ['lazy',pair('if eq(y,0) {x} else {div(mul(x,11),y)}'),'x,11','x,13'],
  ['affine',chain(8),'a,3','a,7'],
  ['wide',pair(tree(0,96)),'-172','-173'],
  ['nested',chain(26),'a,3','a,9'],
  ['weighted',series(64),'x,1)','x,7)'],
  ['ranking',pair(tree(0,39)),'-172','-174'],
  ['loop','program fn step(a:Int,i:Int)->Int{return add(a,i)} fn key(x:Int,y:Int)->Int{return repeat(x,y,step)} return key(0,0)','add','sub'],
  ['score',pair('if lt(y,x){div(x,8)}else{mul(y,32)}'),'x,8','x,4'],
  ['band',pair(tree(0,220)),'-172','-175'],
  ['linear',series(440),'x,1)','x,8)']
];
module.exports=cases.map(([name,a,old,next])=>({name,a,b:a.replace(old,next)}));
