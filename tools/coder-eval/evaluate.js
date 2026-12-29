"use strict";
const {parse,run}=require("../../runelle/pure");
const {Fault}=require("../../runelle/check");
const {buildManifest}=require("./tasks");
const tasks=new Map(buildManifest().tasks.map(t=>[t.id,t]));
function task(id){const t=tasks.get(id);if(!t)throw Error("Unknown task");return t;}
class PolicyError extends Error {}
// A deliberately tiny, closed grammar; the official parser still typechecks it.
function validate(t,source){
 if(typeof source!=="string"||source.length>2048)throw new PolicyError("CandidateLimit");
 const tokens=[];const rx=/[ \t\r\n]+|->|[A-Za-z_][A-Za-z_0-9]*|[0-9]+|[-{}():,]/y;
 let pos=0;
 while(pos<source.length){
  rx.lastIndex=pos;const m=rx.exec(source);
  if(!m)throw new PolicyError("CandidateSyntax");
  pos=rx.lastIndex;if(!/^[ \t\r\n]/.test(m[0]))tokens.push(m[0]);
  if(tokens.length>512)throw new PolicyError("CandidateLimit");
 }
 let i=0,nodes=0;
 function fail(){throw new PolicyError("CandidateSyntax");}
 function take(v){if(tokens[i++]!==v)fail();}
 function expr(depth){
  if(depth>24||++nodes>96)throw new PolicyError("CandidateLimit");
  const v=tokens[i++];
  if(v==="if"){expr(depth+1);take("{");expr(depth+1);take("}");take("else");take("{");expr(depth+1);take("}");return;}
  if(v==="true"||v==="false"||t.params.some(p=>p.name===v))return;
  if(v==="-"||/^[0-9]+$/.test(v||"")){
   const num=v==="-"?tokens[i++]:v;
   if(!/^(0|[1-9][0-9]{0,9})$/.test(num||""))fail();
   return;
  }
  if(["add","sub","mul","div","lt","eq","not"].includes(v)){
   take("(");expr(depth+1);if(v!=="not"){take(",");expr(depth+1);}take(")");return;
  }
  fail();
 }
 take("domain");take("solution");take("export");take("art");take("solve");take("(");
 t.params.forEach((p,j)=>{if(j)take(",");take(p.name);take(":");take(p.type);});
 take(")");take("->");take(t.result);take("{");take("return");expr(0);take("}");
 if(i!==tokens.length)fail();
}
function entry(t,args){
 return "system\naccess solution.solve\nreturn solve("+args.map((v,i)=>{
  if(t.params[i].type==="Bool"&&typeof v==="boolean")return String(v);
  if(t.params[i].type==="Int"&&Number.isInteger(v)&&v>=-2147483648&&v<=2147483647)return String(v);
  throw Error("Invalid trusted input");
 }).join(",")+")";
}
function check(t,source,cases,visible){
 try{validate(t,source); parse(entry(t,cases[0].args),[source]);}
 catch(e){
  if(e instanceof PolicyError)return {status:"policy-rejected",diagnostic:e.message};
  if(e instanceof Fault)return {status:"static-rejected",diagnostic:e.detail.code};
  throw e;
 }
 let passed=0;const failures=[];
 for(const c of cases){
  let actual;
  try{actual={value:run(entry(t,c.args),undefined,[source])};}
  catch(e){if(e instanceof Fault)actual={fault:e.detail.code};else throw e;}
  const expected=c.expected;
  const ok=Object.hasOwn(expected,"fault")?actual.fault===expected.fault:Object.hasOwn(actual,"value")&&actual.value===expected.value;
  if(ok)passed++;else if(visible)failures.push({args:[...c.args],expected:{...expected},actual});
 }
 const result={status:passed===cases.length?"pass":"fail",passed,total:cases.length};
 if(visible)result.failures=failures;
 return result;
}
function getPrompt(id){
 const t=task(id);
 return {id:t.id,signature:t.params.map(p=>p.name+":"+p.type).join(",")+" -> "+t.result,
 instruction:t.instruction,
 rules:"Only domain solution with one export art solve using the exact signature. Use return expression, scalar Int/Bool literals/parameters, if/else, add/sub/mul/div/lt/eq/not. Checked signed 32-bit arithmetic, left-to-right operations, lazy branches, division truncates toward zero. No other syntax or effects.",
 publicExamples:t.publicExamples.map(c=>({args:[...c.args],expected:{...c.expected}}))};
}
function checkVisible(id,source){const t=task(id);return check(t,source,t.publicExamples,true);}
function scoreFrozen(id,source){const t=task(id);return check(t,source,t.hiddenCases,false);}
module.exports={getPrompt,checkVisible,scoreFrozen};
