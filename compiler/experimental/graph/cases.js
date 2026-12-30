'use strict';
// Trusted hand-authored modules and separate, explicitly flattened oracles.
const fs=require('node:fs');
const {join}=require('node:path');
const read=name=>fs.readFileSync(join(__dirname,'../../../examples/modules',name+'.runelle'),'utf8');
const main=read('main'),score=read('scoring'),arithmetic=read('arithmetic');
const min=-2147483648,max=2147483647,O=max+1,D=max+2,L=max+3;
const cases=[];
function closed(entry,libs,flat,want) {
  cases.push({entry,libs,flat,want,pair:false});
}
function pair(imports,body,libs,defs,rows) {
  const tail=' fn key(x:Int,y:Int)->Int{return '+body+'} return key(0,0)';
  cases.push({entry:'program '+imports+tail,libs,flat:'program '+defs+tail,rows,pair:true});
}
const scoring='program fn a(n:Int)->Int{return add(n,n)} fn b(n:Int)->Int{return a(n)} '+
  'fn score(n:Int,t:Bool)->Int{return if t {add(b(n),1)}else{b(n)}} ';
closed(main,[score,arithmetic],scoring+'return score(20,true)',41);
closed(main,[score.replace('scale(n),1','scale(n),2'),arithmetic],
  scoring.replace('b(n),1','b(n),2')+'return score(20,true)',42);
closed(main,[score,arithmetic.replace('add(n,n)','add(n,3)')],
  scoring.replace('add(n,n)','add(n,3)')+'return score(20,true)',24);
const domain=s=>s.replace('module','domain').replace('import','access').replaceAll('fn ','art ');
closed('system access scoring.score return score(-7,false)',[domain(score),domain(arithmetic)],
  scoring+'return score(-7,false)',-14);
pair('import scoring.score','score(x,eq(y,0))',[score,arithmetic],scoring.slice(8),
  [[0,0,1],[20,0,41],[-7,1,-14],[max,0,O],[min,1,O],[-1073741824,1,min],[1073741823,0,max]]);
const classic=cases.at(-1);
cases.push({...classic,entry:classic.entry.replace('program import','system access').replace('fn key','art key'),
  libs:classic.libs.map(domain)});

// Diamond: each sibling defines its own private helper with the same
// local name, signature and index. shared.base must appear just once.
const shared='module shared export fn base(v:Int)->Int{return mul(v,2)}';
const left='module left import shared.base fn private(v:Int)->Int{return add(base(v),3)} '+
  'export fn one(v:Int)->Int{return private(v)}';
const right='module right import shared.base fn private(v:Int)->Int{return sub(base(v),5)} '+
  'export fn two(v:Int)->Int{return private(v)}';
const diamond='fn common(v:Int)->Int{return mul(v,2)} '+
  'fn plus(v:Int)->Int{return add(common(v),3)} fn one(v:Int)->Int{return plus(v)} '+
  'fn minus(v:Int)->Int{return sub(common(v),5)} fn two(v:Int)->Int{return minus(v)}';
const rows=Array.from({length:128},(_,i)=>{
  const x=i*9109-620242,y=17523-i*577;
  return [x,y,2*(x-y)+8];
});
pair('import left.one import right.two','sub(one(x),two(y))',[right,shared,left],diamond,
  [...rows,[min,0,O],[0,max,O],[1073741822,1,O],[1,-1073741823,O],[600000000,-600000000,O]]);
// Imported callback, private call and checked first-fault order.
const step='fn step(a:Int,i:Int)->Int{return add(a,i)}';
pair('import steps.step','repeat(x,y,step)',['module steps export '+step],step,
  [[-1,0,L],[0,min,min],[2,max,O],[3331,2141937532,max],[3332,2141937532,L],[3332,2141937533,O],[10001,0,L]]);
const flip='fn flip(a:Bool,i:Int)->Bool{return not(a)}';
for(const [body,want] of [['not(repeat(4998,false,flip))',true],['not(not(repeat(4998,false,flip)))',L]])
  closed('program import flags.flip return '+body,['module flags export '+flip],
    'program '+flip+' return '+body,want);
const quotient='fn q(a:Int,b:Int)->Int{return div(a,b)}';
const divs='module ratios export '+quotient;
pair('import ratios.q','if eq(y,0){7}else{q(add(x,1),sub(y,1))}',[divs],quotient,
  [[max,0,7],[max,1,O],[2,1,D],[min,-1,1073741823],[11,5,3]]);
pair('import ratios.q','add(q(x,y),add(x,1))',[divs],quotient,
  [[max,0,D],[min,-1,O],[max,1,O],[-10,3,-12]]);
module.exports={cases,main,score,arithmetic,domain};
