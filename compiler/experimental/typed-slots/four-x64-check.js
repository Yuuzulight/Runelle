'use strict';
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const {IRValidationError}=require('../../../ir/validator');
const {compileWindowsFour,compileDarwinFour}=require('./index');

function refusals(rows,target){
  assert(['windows-x64','darwin-x64'].includes(target));
  const win=target==='windows-x64';
  const entry=require.resolve(win?'./win64-source':'./darwin-source');
  const compile=win?compileWindowsFour:compileDarwinFour;
  const [,mod,{source}]=rows.find(([name])=>name==='four live loops');
  const fifth=source.replace('repeat(2,1,c)','repeat(2,repeat(1,1,s),c)');
  const dead=source.replace('repeat(2,1,c)','if true {repeat(2,1,c)} else {repeat(0,0,s)}');
  const unused=source.replace('return repeat(2,1,c)','fn other(x:Int)->Int{return repeat(1,x,s)} return repeat(2,1,c)');
  for(const input of [fifth,dead,unused]){
    assert.throws(()=>require(entry).compileFour(input,target,true),/instruction: repeat/);
  }
  const recursive=structuredClone(mod);
  recursive.functions.at(-1).body.instructions.at(-1).callee=recursive.entry;
  assert.throws(()=>compile(recursive,target),IRValidationError);
  const bad=structuredClone(rows.find(([n])=>n==='wide schedule')[1]);
  bad.functions.at(-1).body.instructions.at(-1).args.pop();
  assert.throws(()=>compile(bad,target),IRValidationError);
  assert.throws(()=>compile(mod,'darwin-arm64'),/Unsupported slots target/);
  for(const [input,...flags] of [[dead,'--four-sites','--optimize'],[fifth,'--four-sites'],
    [unused,'--four-sites','--optimize'],[source,'--wide-pairs'],[source,'--two-repeats'],
    [source,'--four-sites','--wide-pairs'],['program return add(true,1)','--four-sites']]){
    const p=spawnSync(process.execPath,[entry,target,...flags],{input,timeout:10000});
    assert.equal(p.status,1);
    assert.equal(p.stdout.length,0);
    assert(p.stderr.length>0);
  }
  console.log(target,'7 CLI and 6 checked API refusals matched');
}
module.exports={refusals};
