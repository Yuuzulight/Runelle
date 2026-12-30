'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const pure = require('../../runelle/pure');
const { profilePure } = require('../profiler');
const { moduleInspector, inspector } = require('./index');

const cli = ['--permission', '--allow-fs-read=.', require.resolve('./stdin'), '--live-modules'];
const entry = 'system access Count.sum\nreturn invoke sum(3)';
const count = 'domain Count access Math.tick\nexport art sum(n:Int)->Int {\n  return repeat(n,1,tick)}';
const math = 'domain Math\r\nexport art tick(x:Int,i:Int)->Int {\r\n  return invoke add(x,i)}';
const callback = { module:'Math', line:3, column:17, operation:'add', function:'tick', depth:2 };
const caller = { module:'Count', line:3, column:10, operation:'repeat', function:'sum', depth:1 };
const root = { module:null, line:2, column:15, operation:'call', function:null, depth:0 };

test('module CLI suspends before EOF in an imported callback and retains exact caller sites', {timeout:15000}, async t => {
  const child = spawn(process.execPath, cli);
  t.after(() => { if (child.exitCode === null) child.kill(); });
  const exit = once(child,'close');
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  async function ask(line) {
    child.stdin.write(line + '\n');
    const reply = await lines.next();
    assert.equal(reply.done,false);
    return JSON.parse(reply.value);
  }
  assert.deepEqual(await ask(JSON.stringify([entry,count,math])),
    {status:'paused',step:0,fuel:10000,...root,locals:[]});
  assert.equal((await ask('break 2')).module,null);
  assert.equal((await ask('break Count:3:17')).module,'Count');
  assert.deepEqual(await ask('break Math:3:17'),{status:'breakpoint',enabled:true,module:'Math',line:3,column:17});
  for (const wrong of ['break 3','break Count:3:18','break Math:3:10','break Missing:3']) {
    assert.equal((await ask(wrong)).error,'NoSite');
  }
  assert.equal((await ask('break ../Math:3')).error,'Command');
  const paused = await ask('step over');
  assert.deepEqual(paused,{status:'paused',step:5,fuel:9995,...callback,locals:[
    {name:'x',type:'Int',value:1},{name:'i',type:'Int',value:0}]});
  assert.deepEqual((await ask('stack')).frames,[callback,caller,root]);
  assert.deepEqual(await ask('frame 1'),{status:'frame',step:5,fuel:9995,...caller,locals:[{name:'n',type:'Int',value:3}]});
  assert.deepEqual(await ask('inspect'),paused);
  assert.equal((await ask('step out')).locals[1].value,1);
  assert.equal((await ask('continue')).locals[1].value,2);
  assert.deepEqual(await ask('continue'),{status:'done',step:14,fuel:9986,value:4});
  assert.equal((await ask('quit')).status,'closed');
  assert.equal((await exit)[0],0);
});

test('private names and identical coordinates remain distinct across a shared dependency', () => {
  const main = 'program import A.left import B.right return add(left(1),right(2))';
  const a = 'module A import C.inc\nfn helper(x:Int)->Int{return inc(x)} export fn left(x:Int)->Int{return helper(x)}';
  const b = 'module B import C.inc\nfn helper(x:Int)->Int{return inc(x)} export fn right(x:Int)->Int{return helper(x)}';
  const c = 'domain C art unused()->Int{return 0}\nexport art inc(x:Int)->Int{return invoke add(1,x)}';
  for (const sources of [[a,b,c],[b,c,a],[c,a,b]]) {
    const h = moduleInspector(main,sources);
    assert.equal(h.command('break C:1').enabled,true);
    assert.equal(h.command('break B:2').column,30);
    const stop = h.command('continue');
    assert.equal(stop.module,'B');
    assert.equal(stop.locals[0].value,2);
    assert.equal(h.command('step').module,'B');
    assert.equal(h.command('step').module,'C');
    assert.deepEqual(h.command('stack').frames.map(f => f.module),['C','B','B',null]);
    assert.equal(h.command('continue').value,pure.run(main,undefined,sources));
    h.close();
  }
});

test('module first faults and exhaustion match the ordinary interpreter and profiler', () => {
  for (const [n,op,code] of [[3,'add',null],[3,'div','Division'],[10000,'add','Limit']]) {
    const main = entry.replace('(3)','('+n+')');
    const sources = [math.replace('add',op),count];
    const h = moduleInspector(main,sources);
    const outcome = h.command('continue');
    const report = profilePure(main,{sources});
    assert.equal(outcome.step,report.steps);
    assert.equal(outcome.fuel,report.fuel.remaining);
    if (code) {
      assert.throws(() => pure.run(main,undefined,sources), e => e.detail.code === code);
      assert.equal(outcome.code,code);
      assert.equal(report.fault.code,code);
      assert.equal(outcome.module,'Math');
      assert.equal(outcome.function,'tick');
      assert.equal(outcome.line,3);
      assert.equal(outcome.column,code === 'Division' ? 17 : 23);
      assert.deepEqual(h.command('stack').frames.slice(1),[caller,root]);
      assert.deepEqual(h.command('step out'),outcome);
    } else assert.equal(outcome.value,pure.run(main,undefined,sources));
    h.close();
  }
});

test('cancel discards the pending imported division without reducing it', t => {
  const evaluate = t.mock.method(pure,'evaluate');
  const sources = [count,math.replace('add','div')];
  const h = moduleInspector(entry,sources);
  sources[1] = math;
  h.command('break Math:3');
  assert.equal(h.command('continue').operation,'div');
  assert.equal(h.command('quit').status,'closed');
  assert.equal(h.command('continue').status,'closed');
  assert.equal(evaluate.mock.callCount(),0);
});

test('module CLI accepts only bounded closed sets of checked scalar source text', () => {
  for (const [input,code] of [
    [entry,'SourceFrame'], [[entry,{}],'SourceFrame'], [[entry,'../file'],'ModuleHeader'],
    [[entry,count],'MissingModule'], [[entry,count,math,math],'DuplicateModule'],
    [[entry,count,math,'module Extra'],'UnusedModule'],
    [[entry,count,math.replace('export ','')],'PrivateExport'],
    [[entry,count,math.replace('domain Math','domain Math access Count.sum')],'ModuleCycle'],
    [[entry,count,math.replace('domain Math','domain Math form S(x:Int)')],'UnsupportedData'],
    [[entry,count,math.replace('domain Math','domain Math rune x:Int = 1')],'UnsupportedConstants'],
    [[entry,count,math.replace('domain Math','domain Math authority')],'Reserved'],
    [[entry,...Array(17).fill(math)],'ModuleLimit'],
  ]) {
    const result = spawnSync(process.execPath,cli,{input:JSON.stringify(input)+'\n',encoding:'utf8',timeout:5000});
    assert.equal(result.status,1,result.stderr);
    assert.deepEqual(JSON.parse(result.stdout),{status:'closed',error:code});
  }
  assert.throws(() => inspector(entry,true), e => e.detail.code === 'UnsupportedModules');
  assert.equal(inspector('program return 1',true).command('break Math:1').error,'Command');
});
