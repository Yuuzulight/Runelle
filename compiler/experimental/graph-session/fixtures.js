'use strict';
const {cases,score,arithmetic}=require('../graph/cases');
const request=({entry,libs})=>({entry,libraries:libs});
const base=cases.find(c=>c.pair);
const direct=score.replace('scale(n),1','scale(n),2');
const transitive=arithmetic.replace('add(n,n)','add(n,3)');
const edited=base.entry.replace('eq(y,0)','eq(y,1)');
const revisions=[
  [base.entry,score,arithmetic,base.flat],
  [edited,score,arithmetic,base.flat.replace('eq(y,0)','eq(y,1)')],
  [base.entry,direct,arithmetic,base.flat.replace('b(n),1','b(n),2')],
  [base.entry,score,transitive,base.flat.replace('add(n,n)','add(n,3)')]
].map(([entry,s,a,flat])=>({entry,libraries:[s,a],flat}));

// A project has independent entry points. Two consumers share arithmetic
// through different direct libraries. Other entries do not depend on it.
const sibling={
  entry:'program import bonus.adjust fn key(x:Int,y:Int)->Int{return adjust(x,y)} return key(0,0)',
  libraries:['module bonus import arithmetic.scale export fn adjust(a:Int,b:Int)->Int{return sub(scale(a),b)}',arithmetic]
};
const original=[request(base),sibling,...cases.filter(c=>c.pair&&c!==base).map(request),
  {entry:'program import billing.cost fn key(x:Int,y:Int)->Int{return cost(x,y)} return key(0,0)',
   libraries:['module billing export fn cost(a:Int,b:Int)->Int{return if lt(a,0){0}else{mul(a,b)}}']}];
function sequence(n) {
  const initial=original.slice(0,n);
  const entry=initial.slice();
  entry[0]={...entry[0],entry:edited};
  const dependency=entry.slice();
  dependency[0]={entry:edited,libraries:[direct,arithmetic]};
  const indirect=dependency.map(({entry,libraries})=>({entry,libraries:libraries.map(s=>s===arithmetic?transitive:s)}));
  const all=indirect.map(({entry,libraries})=>({entry:entry.replace('->Int{return ','->Int{return add(1,')
    .replace('} return key(0,0)',')} return key(0,0)'),libraries}));
  return {initial,unchanged:initial,entry,direct:dependency,transitive:indirect,all};
}
module.exports={request,original,sequence,revisions};
