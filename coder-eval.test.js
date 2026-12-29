"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {buildManifest,manifestDigest}=require("./tools/coder-eval/tasks");
const {getPrompt,checkVisible,scoreFrozen}=require("./tools/coder-eval/evaluate");
const manifest=buildManifest();
const byId=id=>manifest.tasks.find(t=>t.id===id);
const candidate=(t,expr)=>"domain solution export art solve("+t.params.map(p=>p.name+":"+p.type).join(",")+") -> "+t.result+" { return "+expr+" }";
test("coder evaluation manifest is frozen and split by complete family",()=>{
 assert.equal(manifestDigest(manifest),"4ff4903d75bea18e45f6763c4584507b34f5156bccf0143f658279bb6ca18101");
 assert.deepEqual(manifest,buildManifest());
 assert.equal(manifest.tasks.length,160);
 assert.equal(manifest.tasks.filter(t=>t.split==="dev").length,100);
 assert.equal(manifest.tasks.filter(t=>t.split==="heldout").length,60);
 for(const key of ["id","lineage","solution"])assert.equal(new Set(manifest.tasks.map(t=>t[key])).size,160);
 const dev=new Set(manifest.tasks.filter(t=>t.split==="dev").map(t=>t.family));
 const held=new Set(manifest.tasks.filter(t=>t.split==="heldout").map(t=>t.family));
 assert.equal(dev.size,10);assert.equal(held.size,6);
 for(const family of held)assert.ok(!dev.has(family));
});
test("hidden cases have distinct typed inputs, edge conditions and no public overlap",()=>{
 for(const t of manifest.tasks){
  assert.equal(t.publicExamples.length,3);assert.equal(t.hiddenCases.length,24);
  const cases=[...t.publicExamples,...t.hiddenCases];
  assert.equal(new Set(cases.map(c=>JSON.stringify(c.args))).size,27);
  for(const c of cases)c.args.forEach((x,i)=>{
   if(t.params[i].type==="Bool")assert.equal(typeof x,"boolean");
   else assert.ok(Number.isInteger(x)&&x>=-2147483648&&x<=2147483647);
  });
  t.params.forEach((p,i)=>{if(p.type==="Bool")assert.deepEqual(new Set(t.hiddenCases.map(c=>c.args[i])),new Set([true,false]));});
 }
 const fault=(id,args)=>byId(id).hiddenCases.find(c=>JSON.stringify(c.args)===JSON.stringify(args))?.expected;
 assert.deepEqual(fault("safe-div-00",[-2147483648,-1]),{fault:"Overflow"});
 assert.deepEqual(fault("safe-div-00",[-2147483648,0]),{value:-5});
 assert.deepEqual(fault("scale-bias-00",[2147483647]),{fault:"Overflow"});
 assert.deepEqual(fault("truncate-div-00",[-2147483648]),{value:306783378});
});
test("all 160 synthetic reference solutions pass stable parser and interpreter on 4320 cases",()=>{
 for(const t of manifest.tasks){
  assert.deepEqual(checkVisible(t.id,t.solution),{status:"pass",passed:3,total:3,failures:[]},t.id);
  assert.deepEqual(scoreFrozen(t.id,t.solution),{status:"pass",passed:24,total:24},t.id);
 }
});
test("prompt and hidden scoring do not disclose reference, hidden rows or failures",()=>{
 const t=byId("offset-00"),p=getPrompt(t.id);
 assert.deepEqual(Object.keys(p),["id","signature","instruction","rules","publicExamples"]);
 assert.deepEqual(p.publicExamples,t.publicExamples);
 p.publicExamples[0].args[0]=999;assert.deepEqual(getPrompt(t.id).publicExamples,t.publicExamples);
 const wrong=candidate(t,String(t.publicExamples[0].expected.value));
 assert.equal(checkVisible(t.id,wrong).status,"fail");
 const score=scoreFrozen(t.id,wrong);
 assert.equal(score.status,"fail");assert.deepEqual(Object.keys(score),["status","passed","total"]);
 assert.throws(()=>getPrompt("not-a-task"),/Unknown task/);
});
test("candidate gate refuses non-MVP syntax and effectful constructs before interpreter",()=>{
 const t=byId("offset-00"), valid=t.solution;
 for(const source of [
 "system return 1",valid+" domain extra",valid.replace("export art","grant art"),
 valid.replace("return add(x,-5)","return invoke add(x,-5)"),
 candidate(t,"solve(x)"),candidate(t,"x.field"),candidate(t,"foo(x)"),
 candidate(t,"\"secret\""),candidate(t,"x /* comment */"),candidate(t,"x; return 1"),
 valid.replace("domain solution","domain solution access external.foo"),
 valid.replace("art solve","art elsewhere"),valid.replace("x:Int","x:Bool"),
 valid.replace("-> Int","-> Bool"),valid.replace("return","authority"),
 valid.replace("return","vessel"),valid.replace("return","ward"),valid.replace("return","job"),
 candidate(t,"not(".repeat(26)+"true"+")".repeat(26)),valid+" ".repeat(2048),
 candidate(t,"é"),candidate(t,"+1"),candidate(t,"01")
 ]) assert.equal(checkVisible(t.id,source).status,"policy-rejected",source.slice(0,100));
 assert.equal(checkVisible(t.id,candidate(t,"true")).status,"static-rejected");
 assert.equal(scoreFrozen(t.id,candidate(t,"div(1,0)")).status,"fail");
});
