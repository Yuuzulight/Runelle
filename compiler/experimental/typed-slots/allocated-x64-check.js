'use strict';
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const {verify:checkLayout}=require('./layout-oracle');
const {split}=require('./allocated-fixtures');
const {lowerAllocated,lowerWindowsAllocated}=require('./index');
const {validateModule}=require('../../../ir/validator');
const {lower}=require('../../scalar');
const {fromScalarIR}=require('../../../ir/schema');
const {hash}=require('./mac-wide-check');

function verify(rows,target){
  const windows=target==='windows-x64';
  assert(windows||target==='darwin-x64');
  const entry=require.resolve(windows?'./win64-source':'./darwin-source');
  const plan=windows?lowerWindowsAllocated:lowerAllocated;
  const pins=require('./allocated-pins.json');
  assert.equal(rows.length,48);
  for(const [i,[name,m,{original,source,opt}]] of rows.entries()){
    const pin=pins[i>>1];
    assert.equal(hash(source),pin.source);
    assert.equal(opt,!!(i%2));
    assert.equal(require('../../../ir/evaluator').evaluateModule(original).fuelUsed,pin.used);
    checkLayout(m,windows);
    const {frames,sites,entry:id}=plan(m);
    const {live,stack}=frames[id].layout;
    if(name==='live 7'){
      assert.equal(live,7);
      assert.equal(stack,windows?2432:1264);
      assert.deepEqual(sites.map(s=>s.conflicts),[126,125,123,119,111,95,63]);
    }
    if(name==='split 16'){
      assert.equal(live,1);
      assert.equal(sites.length,16);
      assert.equal(stack,windows?912:464);
      assert(sites.every(s=>s.conflicts===0));
    }
  }
  const valid=split(8,8);
  const dead=valid.replace('r(1)','if true {r(1)} else {repeat(0,1,s)}');
  const unused=valid.replace('fn r','fn extra(x:Int)->Int{return repeat(0,x,s)} fn r');
  function refuse(body,flag){
    const p=spawnSync(process.execPath,[entry,target,flag,'--optimize'],
      {input:'program '+body,timeout:10000});
    assert.equal(p.status,1);
    assert.equal(p.stdout.length,0);
    assert.match(p.stderr.toString(),/instruction: repeat/);
  }
  for(const body of [split(8,9),dead,unused]){
    const source='program '+body;
    validateModule(fromScalarIR(lower(source)));
    assert.throws(()=>require(entry).compileAllocated(source,target,true),/instruction: repeat/);
    refuse(body,'--allocated');
  }
  refuse(valid,'--four-sites');
  refuse(valid,'--wide-pairs');
  console.log(target,'48 independent conflict layouts, 5 CLI and 3 source refusals matched');
}
module.exports={verify};
