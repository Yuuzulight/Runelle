'use strict';
// No binary input. Invalid typed modules and rejected source are data only.
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const {fromScalarIR}=require('../../../ir/schema');
const {lower}=require('../../scalar');
const {compileFourSites}=require('./index');
const {fourSites}=require('../typed-wasm');
const linux='linux-x64',wasm='wasm32-unknown-unknown';
const rows=require('./four-fixtures').fourRows();
const [,deep,{source}]=rows.find(r=>r[0]==='four live loops');
const [,edge]=rows.find(r=>r[0]==='exact budget');
const fifth=source.replace('repeat(2,1,c)','repeat(2,repeat(1,1,s),c)');
const dead=source.replace('repeat(2,1,c)','if true {repeat(2,1,c)} else {repeat(1,1,s)}');
const unused=source.replace('return repeat(2,1,c)','fn unused(x:Int)->Int{return repeat(1,x,s)} return repeat(2,1,c)');
const {IRValidationError}=require('../../../ir/validator');
function rejected(m,why){
  assert.throws(()=>compileFourSites(m,linux),why);
  assert.throws(()=>fourSites.compileTyped(m,wasm),why);
}
for(const input of [fifth,dead,unused]){
  const m=fromScalarIR(lower(input));
  rejected(m,/instruction: repeat/);
  for(const build of [require('./source').compileFourSource,require('./image').buildFourImage])
    assert.throws(()=>build(input,linux,true),/instruction: repeat/);
  assert.throws(()=>fourSites.compileSource(input,wasm,true),/instruction: repeat/);
}
for(const mutate of [
  m=>{m.functions.at(-1).body.instructions.at(-1).callee=m.entry;},
  m=>{m.functions.at(-1).body.instructions.at(-1).type='Bool';},
  m=>{m.functions[0].body.instructions[0].op='read';},
  m=>{m.functions[0].body.instructions[0].cost=10001;}
]){
  const bad=structuredClone(deep);
  mutate(bad);
  rejected(bad,IRValidationError);
}
const free=structuredClone(edge);
free.functions[0].body.instructions[0].cost=0;
rejected(free,IRValidationError);
const [,wide]=rows.find(r=>r[0]==='wide schedule');
const wrong=structuredClone(wide);
wrong.functions.at(-1).body.instructions.at(-1).args.pop();
rejected(wrong,IRValidationError);
for(const [entry,target] of [['./source',linux],['./image',linux],['../typed-wasm/source',wasm]]){
  for(const [input,...flags] of [[dead,'--four-sites','--optimize'],[fifth,'--four-sites'],
    [unused,'--four-sites','--optimize'],[source,'--wide-pairs'],[source,'--two-repeats'],
    [source,'--four-sites','--wide-pairs'],['program return add(true,1)','--four-sites']]){
    const result=spawnSync(process.execPath,[require.resolve(entry),target,...flags],{input,timeout:5000});
    assert.equal(result.status,1);
    assert.equal(result.stdout.length,0);
    assert(result.stderr.length>0);
  }
}
console.log('21 CLI, 18 typed and 9 pre-optimization source refusals matched');
