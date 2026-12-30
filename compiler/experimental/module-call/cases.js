'use strict';
const lo = -2147483648, hi = 2147483647;
const quote = {
  entry:'program import Billing.quote return quote(2,1,false)',
  libs:['domain Math rune one:Int=1; export art inc(n:Int)->Int{return add(n,one)}',
    'module Billing import Math.inc export fn quote(x:Int,y:Int,rev:Bool)->Int{'+
    'return if rev {add(div(10,y),inc(x))} else {add(inc(x),div(10,y))}}'],
  cases:[[2,1,false],[lo,-11,true],[lo,-1,true],[hi,0,true],[hi,0,false],
    [1,0,false],[hi,1,true],[hi-1,1,false],[-50,-3,false],[2,1,false]],
  model(x,y,rev) {
    if (rev && !y) return ['Division',6];
    if (x===hi) return ['Overflow',rev?11:8];
    if (!y) return ['Division',11];
    const result = x+1+Math.trunc(10/y);
    return [result<lo || result>hi ? 'Overflow' : result,11];
  }
};

function branch(left=10,right=4) {
  const libs = [];
  function chain(prefix,count) {
    let dep;
    for (let i=0;i<count;i++) {
      const name = prefix+i;
      libs.push('module '+name+(i?' import '+dep+'.pass'+(i-1):'')+
        ' export fn '+(i===count-1?prefix:'pass'+i)+'(x:Int)->Int{return '+
        (i?'pass'+(i-1)+'(x)':prefix==='West'?'x':'42')+'}');
      dep = name;
    }
    return dep+'.'+prefix;
  }
  // Give each intermediate its own local spelling when forwarding.
  const a = chain('West',left), b = chain('East',right);
  libs.push('module Select import '+a+' import '+b+
    ' export fn choose(x:Int,w:Bool)->Int{return if w {West(x)} else {East(x)}}');
  return {entry:'program import Select.choose return choose(7,true)',libs,
    cases:[[7,true],[lo,false],[hi,true],[0,false],[lo,true],[hi,false]],
    model:(x,w)=>[w?x:42,3+2*(w?left:right)]};
}

function fanout() {
  let cost = 2;
  const libs = ['module Level0 export fn f0()->Bool{return true}'];
  for (let i=1;i<=8;i++) {
    libs.push('module Level'+i+' import Level'+(i-1)+'.f'+(i-1)+
      ' export fn f'+i+'()->Bool{return if f'+(i-1)+'() {if f'+(i-1)+'() {f'+(i-1)+'()} else {false}} else {false}}');
    cost = 3+3*cost;
  }
  libs.push('domain Guard access Level8.f8 export art test(b:Bool)->Bool{return if b {invoke f8()} else {false}}');
  return {entry:'system access Guard.test return invoke test(false)',libs,
    cases:[[false],[true],[false]],model:b=>b?[1,2+cost]:[0,3]};
}
module.exports = {quote,branch,fanout};
