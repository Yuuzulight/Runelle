'use strict';
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createRequire } = require('node:module');
const fromCandidate = createRequire(process.cwd() + '/tools/debugger/index.js');
const pure = fromCandidate('../../runelle/pure');
const { profilePure } = fromCandidate('../profiler');

function cli(bundle, commands, status = 0) {
  const result = spawnSync(process.execPath, [
    '--permission','--allow-fs-read=.','tools/debugger/stdin.js','--live-modules'
  ], { input:[JSON.stringify(bundle),...commands,''].join('\n'), encoding:'utf8',
    timeout:10000, maxBuffer:65536 });
  assert.ifError(result.error);
  assert.equal(result.status,status,result.stdout + result.stderr);
  assert.equal(result.stderr,'');
  const replies = result.stdout.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.equal(replies.length,commands.length+1);
  return replies;
}

// Alternate classic and themed units, in reverse dependency order.
for (let n = 1; n <= 16; n++) {
  const entry = 'system access M0.f0 return invoke f0(false)';
  const sources = Array.from({length:n},(_,i) => {
    const themed = i%2 === 1;
    const next = 'f'+(i+1);
    return (themed ? 'domain ' : 'module ')+'M'+i+
      (i<n-1 ? (themed ? ' access ' : ' import ')+'M'+(i+1)+'.'+next : '')+
      '\nexport '+(themed ? 'art' : 'fn')+' f'+i+'(x:Bool)->Bool {\nreturn '+
      (themed ? 'invoke ' : '')+(i<n-1 ? next : 'not')+'(x)}';
  }).reverse();
  const col = n%2 ? 8 : 15;
  const [,bp,stop,stack,end,closed] = cli([entry,...sources],
    ['break M'+(n-1)+':3:'+col,'continue','stack','continue','quit']);
  assert.equal(bp.enabled,true);
  assert.deepEqual([stop.depth,stop.module,stop.line,stop.column,stop.operation],[n,'M'+(n-1),3,col,'not']);
  assert.deepEqual(stack.frames.map(f => f.module),Array.from({length:n},(_,i) => 'M'+(n-1-i)).concat(null));
  const profile = profilePure(entry,{sources});
  assert.deepEqual(end,{status:'done',step:profile.steps,fuel:profile.fuel.remaining,value:pure.run(entry,undefined,sources)});
  assert.equal(closed.status,'closed');
}
console.log('All 16 mixed chain lengths matched stack, interpreter and profiler');

const root = 'system access Count.sum\nreturn invoke sum(3)';
const count = 'domain Count access Math.tick\nexport art sum(n:Int)->Int {\n  return repeat(n,1,tick)}';
const math = 'domain Math\nexport art tick(x:Int,i:Int)->Int {\n  return invoke div(x,i)}';
const [, , pause, caller, fault, stack, again] = cli([root,count,math],
  ['break Math:3:17','continue','frame 1','continue','stack','step out','quit']);
assert.deepEqual(pause,{status:'paused',step:5,fuel:9995,module:'Math',line:3,column:17,
  operation:'div',function:'tick',depth:2,locals:[{name:'x',type:'Int',value:1},{name:'i',type:'Int',value:0}]});
assert.deepEqual(caller,{status:'frame',step:5,fuel:9995,module:'Count',line:3,column:10,
  operation:'repeat',function:'sum',depth:1,locals:[{name:'n',type:'Int',value:3}]});
assert.deepEqual(fault,{...pause,status:'fault',code:'Division',step:8,fuel:9992});
assert.deepEqual(stack.frames.map(f => [f.module,f.line,f.column]),[['Math',3,17],['Count',3,10],[null,2,15]]);
assert.deepEqual(again,fault);
console.log('Frozen imported fault and caller verified',JSON.stringify(fault));

for (const [unit,code] of [
  ['form Row(n:Int)','UnsupportedData'],
  ['collection Rows(Int,2)','UnsupportedCollection'],
  ['art id<T>(x:T)->T{return x}','UnsupportedGenerics'],
  ['art check(x:Int)->Int geis lt(0,x) {return x}','UnsupportedContracts'],
  ['authority','Reserved'],
  ['input Bytes','Syntax'],
]) {
  const bad = math.replace('domain Math','domain Math '+unit);
  assert.deepEqual(cli([root,count,bad],[],1),[{status:'closed',error:code}]);
  console.log('Refused before pause',code);
}
for (const text of ['../Math','https://example.invalid/Math']) {
  assert.deepEqual(cli([root,count,text],[],1),[{status:'closed',error:'ModuleHeader'}]);
}
console.log('Paths and URLs refused as module headers');
assert.deepEqual(cli([root.replace('system','system input Bytes'),count,math],[],1),
  [{status:'closed',error:'UnsupportedBytes'}]);
console.log('Refused byte input in the entry source');
