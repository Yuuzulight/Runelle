'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');

const digest = bytes => createHash('sha256').update(bytes).digest('hex');

const scanOnly = process.argv[2] === '--bridge-scan';
const focused = scanOnly || process.argv[2] === '--bridge-classify';
const programs = ['stage1','stage2','stage3','parse','root','lower','spaces','tokens','fields','decimals','numbers','prefixes','fixes','stack','mixed','special','direct','bind/special','bind/direct','value/special','value/direct','param/special','param/direct','call/special','call/direct','args/special','args/direct','decl/special','decl/direct','entry/special','entry/direct','top/special','top/direct','graph/special','graph/direct','nest/special','nest/direct','tree/special','tree/direct','math/special','math/direct','wide/direct','shift/special','shift/direct','signature/special','signature/direct','pushes/special','pushes/direct','recur/special','recur/direct','live/special','live/direct','loads/special','loads/direct','scoped/special','scoped/direct','block/special','block/direct','pair/direct','series/direct','deep/direct','tick','header/special','header/direct','loop/special','loop/direct','state/special','state/direct','cursor/special','cursor/direct','guard/special','guard/direct','predicate/special','predicate/direct','walk/special','walk/direct','classify/special','classify/direct','tokcell/special','tokcell/direct','traversal','dispatch','accumulate','sequence','litnum','operands','arith','nested','typed','choice','arms','dual','outer','init','result','readerpass','recursive'];

// Controls are data for the pinned native pass only. No returned byte
// from a rejection can enter assembly, linking or execution.
function rejectControls(cwd,raw,spaces=false) {
  assert.equal(digest(raw),spaces ? '016d26610622e8b44f686331a34c62b127fb6a4bb9fa132b79790c710ad8816c' : '743d28ab030d33f8f913fb483330d04b5d0c26dcc2407f069e59a9fa3b5b47b4');
  const controls = [raw.subarray(1),raw.subarray(0,-1),Buffer.concat([raw,Buffer.of(0)])];
  for (const at of [18,34,49,62,129,202,237,...(spaces ? [669,693] : [398,422])]) {
    for (let i=at; i<at+8; i++) {
      const bad = Buffer.from(raw);
      bad[i] ^= 1;
      controls.push(bad);
    }
  }
  for (const at of spaces ? [75,172,223,256,296,337,352,392,433,449,464,494,527,555,589,647,706,733] : [75,172,223,256,284,318,376,435,468,509,536]) {
    for (let i=at; i<at+9; i++) {
      const bad = Buffer.from(raw);
      bad[i] ^= 1;
      controls.push(bad);
    }
  }
  assert.equal(controls.length,spaces ? 237 : 174);
  for (const input of controls) {
    const result = spawnSync(spaces ? './spaces' : './lower',[],{
      cwd,input,timeout:2000,maxBuffer:4096,env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},
    });
    if (result.error) throw result.error;
    assert.equal(result.status,2);
    assert.equal(result.stdout.length,0);
    assert.equal(result.stderr.length,0);
  }
}

function rejectTokens(cwd,raw,kind='token') {
  const fix = kind === 'fix';
  const prefix = kind === 'prefix';
  const number = kind === 'number';
  const decimal = kind === 'decimal', field = kind === 'field';
  assert.equal(digest(raw),fix ? '6e2a344a1e3e18a16fd1d4c9caeb1279508a3c726e149e3ecfe4b79cce411d7c' :
    prefix ? '383b3ac569f4409b18cf63937bbcf9c42caca2ade61b7ae238f8831c54d77306' :
    number ? '83374ae92d247e0c135d8a30bca5f370430bf128baf3a765540469716bbe2ef6' :
    decimal ? '9bc77aff8ac94835ea050299d3e4e03a8cb2891deb6f36a712cd822062eaba20' :
    field ? 'e87c07d615c6dd5802b3e8a3aaec298383c5287b2ebad7b7fc775b203f7cfeb9' : '056a8d36c1d5fedaeac7e946eb12a3f8c559735facd3f31d51cb9a4a34204aff');
  // One corruption per complete service or trap, plus both length errors.
  const data = [raw.subarray(1),raw.subarray(0,-1),Buffer.concat([raw,Buffer.of(0)])];
  for (const match of raw.toString('hex').matchAll(/415641ff57..415e|b9..00000041ff5720/g)) {
    assert.equal(match.index%2,0);
    const copy = Buffer.from(raw);
    copy[match.index/2] ^= 1;
    data.push(copy);
  }
  if (field || decimal || number || prefix || fix) {
    for (let i=2139;i<2145;i++) {
      const copy = Buffer.from(raw);
      copy[i] ^= 1;
      data.push(copy);
    }
  }
  assert.equal(data.length,fix ? 138 : prefix ? 154 : number ? 147 : decimal ? 113 : field ? 95 : 79);
  for (const input of data) {
    const r = spawnSync(fix ? './fixes' : prefix ? './prefixes' : number ? './numbers' : decimal ? './decimals' : field ? './fields' : './tokens',[],{cwd,input,timeout:2000,maxBuffer:4096,env:{PATH:'/usr/bin:/bin',LC_ALL:'C'}});
    if (r.error) throw r.error;
    assert.deepEqual([r.status,r.stdout.length,r.stderr.length],[2,0,0]);
  }
}

// No generation callback. Node stages only pinned inputs, then verifies
// the finished files after each isolated shell process has exited.
function reproduce(inputs,fixtures,rejected,invalid,scopeRows,lower,skip,tokens,fields,decimals,numbers,prefixes,fixes,compilerBytes) {
  if (!focused) require('./package-check').check();
  const stackCheck = require('./stack-check');
  const recursive = require('./recursive-check').prepare(inputs,compilerBytes);
  const readerPass = require('./reader-compiler').prepare(inputs['compiler.runelle'],compilerBytes,lower);
  const mixed = require('./mixed-check').prepare(inputs['compiler.runelle'],compilerBytes);
  const special = require('./mixed-special').prepare(mixed,compilerBytes);
  const bind = require('./bind-check').prepare(inputs['compiler.runelle'],compilerBytes);
  const value = require('./bind-check').prepare(inputs['compiler.runelle'],compilerBytes,true);
  const param = require('./bind-check').prepare(inputs['compiler.runelle'],compilerBytes,'param');
  const call = require('./bind-check').prepare(inputs['compiler.runelle'],compilerBytes,'call');
  const args = require('./bind-check').prepare(inputs['compiler.runelle'],compilerBytes,'args');
  const decl = require('./bind-check').prepare(inputs['compiler.runelle'],compilerBytes,'decl');
  const entry = require('./bind-check').prepare(inputs['compiler.runelle'],compilerBytes,'entry');
  const top = require('./bind-check').prepare(inputs['compiler.runelle'],compilerBytes,'top');
  const graph = require('./bind-check').prepare(inputs['compiler.runelle'],compilerBytes,'graph');
  const nest = require('./bind-check').prepare(inputs['compiler.runelle'],compilerBytes,'nest');
  const tree = require('./bind-check').prepare(inputs['compiler.runelle'],compilerBytes,'tree');
  const math = require('./bind-check').prepare(inputs['compiler.runelle'],compilerBytes,'math');
  const shift = require('./bind-check').prepare(inputs['compiler.runelle'],compilerBytes,'shift');
  const signature = require('./bind-check').prepare(inputs['compiler.runelle'],compilerBytes,'signature');
  const pushes = require('./bind-check').prepare(inputs['compiler.runelle'],compilerBytes,'pushes');
  const recur = require('./bind-check').prepare(inputs['compiler.runelle'],compilerBytes,'recur');
  const live = require('./bind-check').prepare(inputs['compiler.runelle'],compilerBytes,'live');
  const loads = require('./bind-check').prepare(inputs['compiler.runelle'],compilerBytes,'loads');
  const scoped = require('./bind-check').prepare(inputs['compiler.runelle'],compilerBytes,'scoped');
  const block = require('./bind-check').prepare(inputs['compiler.runelle'],compilerBytes,'block');
  const header = require('./bind-check').prepare(inputs['compiler.runelle'],compilerBytes,'header');
  const loop = require('./bind-check').prepare(inputs['compiler.runelle'],compilerBytes,'loop');
  const state = require('./bind-check').prepare(inputs['compiler.runelle'],compilerBytes,'state');
  const cursor = require('./bind-check').prepare(inputs['compiler.runelle'],compilerBytes,'cursor');
  const guard = require('./bind-check').prepare(inputs['compiler.runelle'],compilerBytes,'guard');
  const predicate = require('./bind-check').prepare(inputs['compiler.runelle'],compilerBytes,'predicate');
  const walk = require('./bind-check').prepare(inputs['compiler.runelle'],compilerBytes,'walk');
  const classify = require('./bind-check').prepare(inputs['compiler.runelle'],compilerBytes,'classify');
  const tokcell = require('./bind-check').prepare(inputs['compiler.runelle'],compilerBytes,'tokcell');
  const typed = require('./arith-check').prepare(inputs['compiler.runelle'],compilerBytes,tokcell.source,'typed');
  const choice = require('./arith-check').prepare(inputs['compiler.runelle'],compilerBytes,tokcell.source,'choice');
  const arms = require('./arith-check').prepare(inputs['compiler.runelle'],compilerBytes,tokcell.source,'arms');
  const dual = require('./arith-check').prepare(inputs['compiler.runelle'],compilerBytes,tokcell.source,'dual');
  const lookup = require('./arith-check').prepare(inputs['compiler.runelle'],compilerBytes,tokcell.source,'lookup');
  const outer = require('./arith-check').prepare(inputs['compiler.runelle'],compilerBytes,tokcell.source,'outer');
  const returns = require('./arith-check').prepare(inputs['compiler.runelle'],compilerBytes,tokcell.source,'result');
  const init = require('./arith-check').prepare(inputs['compiler.runelle'],compilerBytes,tokcell.source,'init');
  const nested = require('./arith-check').prepare(inputs['compiler.runelle'],compilerBytes,tokcell.source,true);
  const arith = require('./arith-check').prepare(inputs['compiler.runelle'],compilerBytes,tokcell.source);
  const pair = require('./pair-check').prepare(inputs['compiler.runelle'],compilerBytes,tokcell.source);
  const litnum = require('./litnum-check').prepare(inputs['compiler.runelle'],compilerBytes,tokcell.source);
  const sequence = require('./sequence-check').prepare(inputs['compiler.runelle'],compilerBytes,tokcell.source);
  const accumulate = require('./accumulate-check').prepare(inputs['compiler.runelle'],compilerBytes,tokcell.source);
  const dispatch = require('./dispatch-check').prepare(inputs['compiler.runelle'],compilerBytes,tokcell.source);
  const wide = require('./bind-check').prepare(inputs['compiler.runelle'],compilerBytes,'wide');
  assert.deepEqual(wide.pass,math.pass);
  const traversal = require('./argument-check').prepare(inputs['compiler.runelle'],compilerBytes);
  const tick = require('./tick-check').prepare(inputs['compiler.runelle'],compilerBytes);
  const depthReplay = require('./depth-check').prepare(compilerBytes);
  const stack = stackCheck.prepare(inputs['compiler.runelle'],compilerBytes);
  assert.deepEqual([fixtures.length,rejected.length,invalid.length,scopeRows.length],[249,378,319,33]);
  scopeRows.forEach(({source},i) => {
    inputs['scope-'+i] = Buffer.from('\x02'+source);
    inputs['direct-'+i] = Buffer.from(source);
  });
  fixtures.forEach(([source],i) => { inputs['good-'+i] = Buffer.from(source); });
  rejected.forEach((source,i) => { inputs['bad-'+i] = Buffer.from(source); });
  invalid.forEach((prefix,i) => { inputs['invalid-'+i] = prefix; });
  const manifest = Object.keys(inputs).sort().map(name =>
    digest(inputs[name])+'  ../input/'+name+'\n').join('');
  assert.equal(digest(manifest),'df1e2c7267e830609ad9907bac50781107d0458ebe2cdbc0171c5c120ec3c940');
  const script = fs.readFileSync(join(__dirname,'reproduce-linux.sh'));
  function once(tamper=false) {
    const cwd = fs.mkdtempSync('/tmp/runelle-reproduce-');
    try {
      fs.mkdirSync(join(cwd,'input'));
      for (const [name,bytes] of Object.entries(inputs))
        fs.writeFileSync(join(cwd,'input',name),bytes,{flag:'wx'});
      fs.writeFileSync(join(cwd,'tick.runelle'),tick.lower,{flag:'wx'});
      fs.writeFileSync(join(cwd,'traversal.runelle'),traversal.probe,{flag:'wx'});
      fs.writeFileSync(join(cwd,'recursive.runelle'),recursive.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'readerpass.runelle'),readerPass.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'lower.runelle'),lower,{flag:'wx'});
      fs.writeFileSync(join(cwd,'spaces.runelle'),skip,{flag:'wx'});
      fs.writeFileSync(join(cwd,'tokens.runelle'),tokens,{flag:'wx'});
      fs.writeFileSync(join(cwd,'fields.runelle'),fields,{flag:'wx'});
      fs.writeFileSync(join(cwd,'decimals.runelle'),decimals,{flag:'wx'});
      fs.writeFileSync(join(cwd,'numbers.runelle'),numbers,{flag:'wx'});
      fs.writeFileSync(join(cwd,'prefixes.runelle'),prefixes,{flag:'wx'});
      fs.writeFileSync(join(cwd,'fixes.runelle'),fixes,{flag:'wx'});
      fs.writeFileSync(join(cwd,'stack.runelle'),stack.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'mixed.runelle'),mixed.source,{flag:'wx'});
      fs.copyFileSync(join(__dirname,'mixed-runtime.c'),join(cwd,'mixed-runtime.c'));
      fs.writeFileSync(join(cwd,'mixed-lower.runelle'),special.source,{flag:'wx'});
      fs.copyFileSync(join(__dirname,'mixed-direct.S'),join(cwd,'mixed-direct.S'));
      fs.copyFileSync(join(__dirname,'signature-direct.S'),join(cwd,'signature-direct.S'));
      fs.copyFileSync(join(__dirname,'recur-direct.S'),join(cwd,'recur-direct.S'));
      fs.writeFileSync(join(cwd,'bind.runelle'),bind.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'value.runelle'),value.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'param.runelle'),param.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'call.runelle'),call.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'args.runelle'),args.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'decl.runelle'),decl.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'entry.runelle'),entry.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'top.runelle'),top.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'graph.runelle'),graph.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'nest.runelle'),nest.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'tree.runelle'),tree.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'math.runelle'),math.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'shift.runelle'),shift.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'signature.runelle'),signature.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'pushes.runelle'),pushes.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'recur.runelle'),recur.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'live.runelle'),live.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'loads.runelle'),loads.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'scoped.runelle'),scoped.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'block.runelle'),block.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'header.runelle'),header.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'loop.runelle'),loop.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'state.runelle'),state.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'cursor.runelle'),cursor.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'guard.runelle'),guard.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'predicate.runelle'),predicate.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'walk.runelle'),walk.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'classify.runelle'),classify.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'typed.runelle'),typed.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'choice.runelle'),choice.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'arms.runelle'),arms.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'dual.runelle'),dual.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'outer.runelle'),outer.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'result.runelle'),returns.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'init.runelle'),init.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'nested.runelle'),nested.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'arith.runelle'),arith.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'pair.runelle'),pair.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'litnum.runelle'),litnum.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'sequence.runelle'),sequence.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'accumulate.runelle'),accumulate.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'dispatch.runelle'),dispatch.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'tokcell.runelle'),tokcell.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'wide.runelle'),wide.source,{flag:'wx'});
      fs.writeFileSync(join(cwd,'bind-lower.runelle'),bind.lower,{flag:'wx'});
      fs.writeFileSync(join(cwd,'value-lower.runelle'),value.lower,{flag:'wx'});
      fs.writeFileSync(join(cwd,'param-lower.runelle'),param.lower,{flag:'wx'});
      fs.writeFileSync(join(cwd,'call-lower.runelle'),call.lower,{flag:'wx'});
      fs.writeFileSync(join(cwd,'args-lower.runelle'),args.lower,{flag:'wx'});
      fs.writeFileSync(join(cwd,'decl-lower.runelle'),decl.lower,{flag:'wx'});
      fs.writeFileSync(join(cwd,'entry-lower.runelle'),entry.lower,{flag:'wx'});
      fs.writeFileSync(join(cwd,'top-lower.runelle'),top.lower,{flag:'wx'});
      fs.writeFileSync(join(cwd,'graph-lower.runelle'),graph.lower,{flag:'wx'});
      fs.writeFileSync(join(cwd,'nest-lower.runelle'),nest.lower,{flag:'wx'});
      fs.writeFileSync(join(cwd,'tree-lower.runelle'),tree.lower,{flag:'wx'});
      fs.writeFileSync(join(cwd,'math-lower.runelle'),math.lower,{flag:'wx'});
      fs.writeFileSync(join(cwd,'shift-lower.runelle'),shift.lower,{flag:'wx'});
      fs.writeFileSync(join(cwd,'signature-lower.runelle'),signature.lower,{flag:'wx'});
      fs.writeFileSync(join(cwd,'pushes-lower.runelle'),pushes.lower,{flag:'wx'});
      fs.writeFileSync(join(cwd,'recur-lower.runelle'),recur.lower,{flag:'wx'});
      fs.writeFileSync(join(cwd,'live-lower.runelle'),live.lower,{flag:'wx'});
      fs.writeFileSync(join(cwd,'loads-lower.runelle'),loads.lower,{flag:'wx'});
      fs.writeFileSync(join(cwd,'scoped-lower.runelle'),scoped.lower,{flag:'wx'});
      fs.writeFileSync(join(cwd,'block-lower.runelle'),block.lower,{flag:'wx'});
      fs.writeFileSync(join(cwd,'header-lower.runelle'),header.lower,{flag:'wx'});
      fs.writeFileSync(join(cwd,'loop-lower.runelle'),loop.lower,{flag:'wx'});
      fs.writeFileSync(join(cwd,'state-lower.runelle'),state.lower,{flag:'wx'});
      fs.writeFileSync(join(cwd,'cursor-lower.runelle'),cursor.lower,{flag:'wx'});
      fs.writeFileSync(join(cwd,'guard-lower.runelle'),guard.lower,{flag:'wx'});
      fs.writeFileSync(join(cwd,'predicate-lower.runelle'),predicate.lower,{flag:'wx'});
      fs.writeFileSync(join(cwd,'walk-lower.runelle'),walk.lower,{flag:'wx'});
      fs.writeFileSync(join(cwd,'classify-lower.runelle'),classify.lower,{flag:'wx'});
      fs.writeFileSync(join(cwd,'tokcell-lower.runelle'),tokcell.lower,{flag:'wx'});
      const launch = () => execFileSync('/bin/sh',['-s'],{
        cwd,input:script,timeout:25000,maxBuffer:65536,env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},
      });
      if (tamper) {
        fs.appendFileSync(join(cwd,'input','good-0'),' ');
        assert.throws(launch,e => e.status === 1);
        assert.deepEqual(fs.readdirSync(join(cwd,'out')),['inputs.sha256']);
        return;
      }
      launch();
      const read = name => fs.readFileSync(join(cwd,'out',name));
      assert.deepEqual(read('inputs.sha256'),Buffer.from(manifest));
      const outDir = join(cwd,'out');
      if (!focused) traversal.replay(outDir);
      stackCheck.linked(outDir,special.pass,'lower');
      const bindDir = join(outDir,'bind');
      const valueDir = join(outDir,'value');
      const paramDir = join(outDir,'param');
      const callDir = join(outDir,'call');
      const argsDir = join(outDir,'args');
      const declDir = join(outDir,'decl');
      const entryDir = join(outDir,'entry');
      const topDir = join(outDir,'top');
      const graphDir = join(outDir,'graph');
      const nestDir = join(outDir,'nest');
      const treeDir = join(outDir,'tree');
      const mathDir = join(outDir,'math');
      const shiftDir = join(outDir,'shift');
      const signatureDir = join(outDir,'signature');
      const pushesDir = join(outDir,'pushes');
      const recurDir = join(outDir,'recur');
      const liveDir = join(outDir,'live');
      const loadsDir = join(outDir,'loads');
      const scopedDir = join(outDir,'scoped');
      const blockDir = join(outDir,'block');
      const headerDir = join(outDir,'header');
      const loopDir = join(outDir,'loop');
      const stateDir = join(outDir,'state');
      const cursorDir = join(outDir,'cursor');
      const guardDir = join(outDir,'guard');
      const predicateDir = join(outDir,'predicate');
      const walkDir = join(outDir,'walk');
      const classifyDir = join(outDir,'classify');
      const tokcellDir = join(outDir,'tokcell');
      const wideDir = join(outDir,'wide');
      stackCheck.linked(bindDir,bind.pass,'bind');
      stackCheck.linked(valueDir,value.pass,'value');
      stackCheck.linked(paramDir,param.pass,'param');
      stackCheck.linked(callDir,call.pass,'call');
      stackCheck.linked(argsDir,args.pass,'args');
      stackCheck.linked(declDir,decl.pass,'decl');
      stackCheck.linked(entryDir,entry.pass,'entry');
      stackCheck.linked(topDir,top.pass,'top');
      stackCheck.linked(graphDir,graph.pass,'graph');
      stackCheck.linked(nestDir,nest.pass,'nest');
      stackCheck.linked(treeDir,tree.pass,'tree');
      stackCheck.linked(mathDir,math.pass,'math');
      stackCheck.linked(shiftDir,shift.pass,'shift');
      stackCheck.linked(signatureDir,signature.pass,'signature');
      stackCheck.linked(pushesDir,pushes.pass,'pushes');
      stackCheck.linked(recurDir,recur.pass,'recur');
      stackCheck.linked(liveDir,live.pass,'live');
      stackCheck.linked(loadsDir,loads.pass,'loads');
      stackCheck.linked(scopedDir,scoped.pass,'scoped');
      stackCheck.linked(blockDir,block.pass,'block');
      stackCheck.linked(headerDir,header.pass,'header');
      stackCheck.linked(loopDir,loop.pass,'loop');
      stackCheck.linked(stateDir,state.pass,'state');
      stackCheck.linked(cursorDir,cursor.pass,'cursor');
      stackCheck.linked(guardDir,guard.pass,'guard');
      stackCheck.linked(predicateDir,predicate.pass,'predicate');
      stackCheck.linked(walkDir,walk.pass,'walk');
      stackCheck.linked(classifyDir,classify.pass,'classify');
      stackCheck.linked(tokcellDir,tokcell.pass,'tokcell');
      for (const stage of ['stage2','stage3']) {
        assert.deepEqual(read('special.'+stage),special.pass);
        assert.deepEqual(read('bind/special.'+stage),bind.pass);
        assert.deepEqual(read('value/special.'+stage),value.pass);
        assert.deepEqual(read('param/special.'+stage),param.pass);
        assert.deepEqual(read('call/special.'+stage),call.pass);
        assert.deepEqual(read('args/special.'+stage),args.pass);
        assert.deepEqual(read('decl/special.'+stage),decl.pass);
        assert.deepEqual(read('entry/special.'+stage),entry.pass);
        assert.deepEqual(read('top/special.'+stage),top.pass);
        assert.deepEqual(read('graph/special.'+stage),graph.pass);
        assert.deepEqual(read('nest/special.'+stage),nest.pass);
        assert.deepEqual(read('tree/special.'+stage),tree.pass);
        assert.deepEqual(read('math/special.'+stage),math.pass);
        assert.deepEqual(read('shift/special.'+stage),shift.pass);
        assert.deepEqual(read('signature/special.'+stage),signature.pass);
        assert.deepEqual(read('pushes/special.'+stage),pushes.pass);
        assert.deepEqual(read('recur/special.'+stage),recur.pass);
        assert.deepEqual(read('live/special.'+stage),live.pass);
        assert.deepEqual(read('loads/special.'+stage),loads.pass);
        assert.deepEqual(read('scoped/special.'+stage),scoped.pass);
        assert.deepEqual(read('block/special.'+stage),block.pass);
        assert.deepEqual(read('header/special.'+stage),header.pass);
        assert.deepEqual(read('loop/special.'+stage),loop.pass);
        assert.deepEqual(read('state/special.'+stage),state.pass);
        assert.deepEqual(read('cursor/special.'+stage),cursor.pass);
        assert.deepEqual(read('guard/special.'+stage),guard.pass);
        assert.deepEqual(read('predicate/special.'+stage),predicate.pass);
        assert.deepEqual(read('walk/special.'+stage),walk.pass);
        assert.deepEqual(read('classify/special.'+stage),classify.pass);
        assert.deepEqual(read('tokcell/special.'+stage),tokcell.pass);
        assert.deepEqual(read('wide/special.'+stage),wide.pass);
        assert.deepEqual(read('bind/body.'+stage),bind.bytes);
        assert.deepEqual(read('value/body.'+stage),value.bytes);
        assert.deepEqual(read('param/body.'+stage),param.bytes);
        assert.deepEqual(read('call/body.'+stage),call.bytes);
        assert.deepEqual(read('args/body.'+stage),args.bytes);
        assert.deepEqual(read('decl/body.'+stage),decl.bytes);
        assert.deepEqual(read('entry/body.'+stage),entry.bytes);
        assert.deepEqual(read('top/body.'+stage),top.bytes);
        assert.deepEqual(read('graph/body.'+stage),graph.bytes);
        assert.deepEqual(read('nest/body.'+stage),nest.bytes);
        assert.deepEqual(read('tree/body.'+stage),tree.bytes);
        assert.deepEqual(read('math/body.'+stage),math.bytes);
        assert.deepEqual(read('shift/body.'+stage),shift.bytes);
        assert.deepEqual(read('signature/body.'+stage),signature.bytes);
        assert.deepEqual(read('pushes/body.'+stage),pushes.bytes);
        assert.deepEqual(read('recur/body.'+stage),recur.bytes);
        assert.deepEqual(read('live/body.'+stage),live.bytes);
        assert.deepEqual(read('loads/body.'+stage),loads.bytes);
        assert.deepEqual(read('scoped/body.'+stage),scoped.bytes);
        assert.deepEqual(read('block/body.'+stage),block.bytes);
        assert.deepEqual(read('header/body.'+stage),header.bytes);
        assert.deepEqual(read('loop/body.'+stage),loop.bytes);
        assert.deepEqual(read('state/body.'+stage),state.bytes);
        assert.deepEqual(read('cursor/body.'+stage),cursor.bytes);
        assert.deepEqual(read('guard/body.'+stage),guard.bytes);
        assert.deepEqual(read('predicate/body.'+stage),predicate.bytes);
        assert.deepEqual(read('walk/body.'+stage),walk.bytes);
        assert.deepEqual(read('classify/body.'+stage),classify.bytes);
        assert.deepEqual(read('tokcell/body.'+stage),tokcell.bytes);
        assert.deepEqual(read('wide/body.'+stage),wide.bytes);
        assert.deepEqual(read('mixed.'+stage),mixed.bytes);
      }
      execFileSync('/bin/sh',['-s'],{
        cwd:outDir,input:fs.readFileSync(join(__dirname,'mixed-direct.sh')),
        timeout:15000,maxBuffer:65536,env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},
      });
      const binaries = {};
      for (const name of programs) {
        binaries[name] = read(name);
        binaries[name+'.bin'] = read(name+'.bin');
      }
      const recursiveImages = recursive.verify(outDir,fixtures,rejected,invalid);
      const readerImages = readerPass.verify(outDir);
      const typedImages = typed.verify(outDir);
      const choiceImages = choice.verify(outDir);
      const armsImages = arms.verify(outDir);
      const dualImages = dual.verify(outDir);
      assert.deepEqual(lookup.source,outer.source);
      const outerImages = outer.verify(outDir);
      const initImages = init.verify(outDir);
      const returnImages = returns.verify(outDir);
      const lookupImages = lookup.verify(outDir);
      const nestedImages = nested.verify(outDir);
      const arithmeticImages = arith.verify(outDir);
      const pairImages = pair.verify(outDir);
      const literalImages = litnum.verify(outDir);
      const sequenceImages = sequence.verify(outDir);
      const scanImages = accumulate.verify(outDir,scanOnly);
      if (scanOnly) return {binaries,recursiveImages,readerImages,returnImages,initImages,lookupImages,outerImages,dualImages,armsImages,choiceImages,typedImages,nestedImages,arithmeticImages,pairImages,literalImages,sequenceImages,scanImages};
      const initialImages = dispatch.verify(outDir);
      if (focused) {
        require('./bind-check').verify(walkDir,walk,'walk');
        require('./bind-check').verify(classifyDir,classify,'classify');
        require('./bind-check').verify(tokcellDir,tokcell,'tokcell');
        return {binaries,recursiveImages,readerImages,returnImages,initImages,lookupImages,outerImages,dualImages,armsImages,choiceImages,typedImages,nestedImages,arithmeticImages,pairImages,literalImages,sequenceImages,scanImages,initialImages};
      }
      require('./mixed-special').verify(outDir,special,mixed);
      require('./bind-check').verify(signatureDir,signature,'signature');
      require('./bind-check').verify(pushesDir,pushes,'pushes');
      require('./bind-check').verify(recurDir,recur,'recur');
      require('./bind-check').verify(liveDir,live,'live');
      require('./bind-check').verify(loadsDir,loads,'loads');
      require('./bind-check').verify(scopedDir,scoped,'scoped');
      require('./bind-check').verify(blockDir,block,'block');
      require('./bind-check').verify(headerDir,header,'header');
      require('./bind-check').verify(loopDir,loop,'loop');
      require('./bind-check').verify(stateDir,state,'state');
      require('./bind-check').verify(cursorDir,cursor,'cursor');
      require('./bind-check').verify(guardDir,guard,'guard');
      require('./bind-check').verify(predicateDir,predicate,'predicate');
      require('./bind-check').verify(walkDir,walk,'walk');
      require('./bind-check').verify(classifyDir,classify,'classify');
      require('./bind-check').verify(tokcellDir,tokcell,'tokcell');
      require('./bind-check').verify(bindDir,bind);
      require('./bind-check').verify(valueDir,value,true);
      require('./bind-check').verify(paramDir,param,'param');
      require('./bind-check').verify(callDir,call,'call');
      require('./bind-check').verify(argsDir,args,'args');
      require('./bind-check').verify(declDir,decl,'decl');
      require('./bind-check').verify(entryDir,entry,'entry');
      require('./bind-check').verify(topDir,top,'top');
      require('./bind-check').verify(graphDir,graph,'graph');
      require('./bind-check').verify(nestDir,nest,'nest');
      require('./bind-check').verify(treeDir,tree,'tree');
      require('./bind-check').verify(mathDir,math,'math');
      require('./bind-check').verify(shiftDir,shift,'shift');
      require('./bind-check').verify(wideDir,wide,'wide');
      const tickImages = tick.replay(outDir);
      const depthImages = depthReplay(outDir);
      const objects = fixtures.map(([,,root,expected,prefix],i) => {
        assert.deepEqual(read('good-'+i+'.tree'),prefix);
        const object = read('good-'+i+'.o');
        assert.deepEqual(object,expected);
        assert.deepEqual(object.subarray(549),root);
        assert.deepEqual(recursiveImages.objects[i],object);
        return recursiveImages.objects[i];
      });
      // Neither the bootstrap output nor the scope record enters a linker.
      scopeRows.forEach(({tree,blob},i) => {
        assert.deepEqual(read('scope-'+i+'.tree'),tree);
        assert.deepEqual(read('direct-'+i+'.raw'),blob);
      });
      const reader = {raw:read('reader.stage3'),pass:read('lower.stage3'),specialized:read('specialized.stage3')};
      assert.deepEqual(reader.pass,read('lower.text'));
      assert.equal(digest(reader.pass),'30e1792ca085cff87f43179bdb5cfdf28eb76ab33665cc13a9d99d1c99a5b504');
      rejectControls(join(cwd,'out'),reader.raw);
      // The complete experimental parser and the extracted probe begin with the
      // same three helper bodies after the 11-byte entry jump.
      assert.deepEqual(reader.raw.subarray(11,251),binaries['parse.bin'].subarray(11,251));
      reader.scanners = ['skip','scan'].map(name => {
        const raw = read(name+'.stage3'), specialized = read(name+'.out.stage3');
        assert.deepEqual(raw,read(name+'.stage2'));
        assert.deepEqual(specialized,read(name+'.out.stage2'));
        assert.deepEqual(raw.subarray(11,251),reader.raw.subarray(11,251));
        return {raw,specialized,pass:binaries['spaces.bin']};
      });
      rejectControls(join(cwd,'out'),reader.scanners[0].raw,true);
      reader.token = {raw:read('token.stage3'),specialized:read('token.out.stage3'),pass:binaries['tokens.bin']};
      assert.deepEqual(reader.token.raw,read('token.stage2'));
      assert.deepEqual(reader.token.specialized,read('token.out.stage2'));
      // The entire helper closure, excluding the entry jump and probe main,
      // must also occur at the same offsets in the full compiler.
      assert.deepEqual(reader.token.raw.subarray(11,2145),binaries['stage3.bin'].subarray(11,2145));
      rejectTokens(join(cwd,'out'),reader.token.raw);
      reader.field = {raw:read('field.stage3'),specialized:read('field.out.stage3'),pass:binaries['fields.bin']};
      assert.deepEqual(reader.field.raw,read('field.stage2'));
      assert.deepEqual(reader.field.specialized,read('field.out.stage2'));
      assert.deepEqual(reader.field.raw.subarray(11,2145),reader.token.raw.subarray(11,2145));
      rejectTokens(join(cwd,'out'),reader.field.raw,'field');
      reader.decimal = {raw:read('decimal.stage3'),specialized:read('decimal.out.stage3'),pass:binaries['decimals.bin']};
      assert.deepEqual(reader.decimal.raw,read('decimal.stage2'));
      assert.deepEqual(reader.decimal.specialized,read('decimal.out.stage2'));
      assert.deepEqual(reader.decimal.raw.subarray(11,2145),reader.token.raw.subarray(11,2145));
      rejectTokens(join(cwd,'out'),reader.decimal.raw,'decimal');
      reader.number = {raw:read('number.stage3'),specialized:read('number.out.stage3'),pass:binaries['numbers.bin']};
      assert.deepEqual(reader.number.raw,read('number.stage2'));
      assert.deepEqual(reader.number.specialized,read('number.out.stage2'));
      assert.deepEqual(reader.number.raw.subarray(11,2762),binaries['stage3.bin'].subarray(11,2762));
      rejectTokens(join(cwd,'out'),reader.number.raw,'number');
      reader.prefix = {raw:read('prefix.stage3'),specialized:read('prefix.out.stage3'),pass:binaries['prefixes.bin']};
      assert.deepEqual(reader.prefix.raw,read('prefix.stage2'));
      assert.deepEqual(reader.prefix.specialized,read('prefix.out.stage2'));
      assert.deepEqual(reader.prefix.raw.subarray(11,3451),reader.number.raw.subarray(11,3451));
      rejectTokens(join(cwd,'out'),reader.prefix.raw,'prefix');
      reader.fix = {raw:read('fix.stage3'),specialized:read('fix.out.stage3'),pass:binaries['fixes.bin']};
      assert.deepEqual(reader.fix.raw,read('fix.stage2'));
      assert.deepEqual(reader.fix.specialized,read('fix.out.stage2'));
      assert.deepEqual(reader.fix.raw.subarray(11,2762),binaries['stage3.bin'].subarray(11,2762));
      rejectTokens(join(cwd,'out'),reader.fix.raw,'fix');
      const dir = join(cwd,'out');
      for (const name of ['stack.stage2','stack.stage3','stack.bin','stack.text'])
        assert.deepEqual(read(name),stack.bytes);
      const ops = stackCheck.linked(dir,stack.bytes);
      // Fresh processes. Replay all successes after all failures.
      for (const {input,expected} of [...stack.rows,...stack.rows.slice(0,4)]) {
        const result = spawnSync('./stack',[],{
          cwd:dir,env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},input,timeout:2000,maxBuffer:128,
        });
        if (result.error) throw result.error;
        assert.equal(result.status,expected.status);
        assert.equal(result.stderr.length,0);
        assert.deepEqual(result.stdout,expected.bytes);
      }
      console.log(ops,'linked stack probe instructions, 8 successful traces and 45 empty rejections');
      for (const name of ['mixed.stage2','mixed.stage3','mixed.bin','mixed.text'])
        assert.deepEqual(read(name),mixed.bytes);
      const count = stackCheck.linked(dir,mixed.bytes,true);
      for (const [i,{input,expected}] of mixed.rows.entries()) {
        const result = spawnSync('./mixed',[],{
          cwd:dir,env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},input,timeout:2000,maxBuffer:256,
        });
        if (result.error) throw result.error;
        assert.equal(result.status,expected.status,'mixed row '+i);
        assert.equal(result.stderr.length,0);
        if (!result.status)
          require('./mixed-check').validate(result.stdout,input[0],expected.bytes.length===162);
        assert.deepEqual(result.stdout,expected.bytes,'mixed trace '+i);
        const direct = spawnSync('./direct',[],{
          cwd:dir,env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},input,timeout:2000,maxBuffer:256,
        });
        if (direct.error) throw direct.error;
        assert.equal(direct.status,result.status,'direct row '+i);
        assert.equal(direct.stderr.length,0);
        assert.deepEqual(direct.stdout,result.stdout,'direct trace '+i);
      }
      console.log(count,'linked mixed instructions, direct and adapter matched,',mixed.successes,'traces and',mixed.failures,'empty rejections');
      return {binaries,recursiveImages,readerImages,returnImages,initImages,lookupImages,outerImages,dualImages,armsImages,choiceImages,typedImages,nestedImages,arithmeticImages,pairImages,literalImages,sequenceImages,scanImages,initialImages,objects,reader,depthImages,tickImages};
    } finally {
      fs.rmSync(cwd,{recursive:true,force:true});
    }
  }
  once(true); // A semantically harmless corpus change must fail before compilation.
  const first = once(), second = once();
  assert.deepEqual(first,second);
  assert.deepEqual(second.binaries.stage2,second.binaries.stage3);
  // Preserve the ordered linked hashes through ecbb0ff.
  const prior = programs.filter(k=>k!=='recursive');
  assert.equal(prior.length,96);
  const linked = prior.map(k => digest(second.binaries[k]));
  assert.equal(digest(linked.slice(0,82).join('')),
    '95fde177890d785c2d6cc7a894887f739866df6283eb252ce3211fbf16f0c016');
  assert.equal(prior[82],'accumulate');
  assert.equal(linked[82],'e9112b0aa3fef03329ae35e7d72acc5d25de67c6eb63bc56125a1d1e2df79dc1');
  assert.equal(prior[83],'sequence');
  assert.equal(linked[83],'dd513ffc938169d25b76dea274c0ffb165f7c9a3dba1a6876edbcc50c1e73187');
  assert.equal(prior[84],'litnum');
  assert.equal(linked[84],'e4314d16bae07cd442cf5122eeede2bbb36f5c3be34bee2004ca4ed85d830741');
  assert.equal(prior[85],'operands');
  assert.equal(linked[85],'3477b37a6406b0aa86e45086c38a56f336ae3de99761d68ab87098275943064e');
  assert.equal(prior[86],'arith');
  assert.equal(linked[86],'54d72116b8c81afa8683ceb6191b67d531b8a5d9562aa8f035a4bcde27dee4c2');
  assert.equal(prior[87],'nested');
  assert.equal(linked[87],'f36f3a43abf63d2aba329290b312b114cca7a07c3d67b14117d33448efc37cd2');
  assert.equal(prior[88],'typed');
  assert.equal(linked[88],'72239488e8b36ed15f001694c1c63f89e062fc758f76db6563f962b6c3d6a030');
  assert.equal(prior[89],'choice');
  assert.equal(linked[89],'f0f6b9872fa5977207fae71b01eafc6fe3fb0f45adb8f495981ba47216540ff2');
  assert.equal(prior[90],'arms');
  assert.equal(linked[90],'93d1d56b52ae394653958bb1ccb9edc10dde811ac1416c739a0fb01ebe19edad');
  assert.equal(prior[91],'dual');
  assert.equal(linked[91],'1d747508d4ec1823ab1c6e3c9d40aa8d8af3a2cc403808673f414e07de396ddb');
  assert.equal(prior[92],'outer');
  assert.equal(linked[92],'34b53fb146d29fba89d70f379d0408b29ab7990bcbad7bbd4efe64bdd9bcf1a5');
  assert.equal(prior[93],'init');
  assert.equal(linked[93],'6852b4ab32024194680586bd37aefe4dee0d3d878c2ed0b2f86e99256366cc84');
  assert.equal(prior[94],'result');
  assert.equal(linked[94],'028c24a9889670a3aa5088bd3af0832e5015937b181de49a4e4a9cc8a20f646e');
  assert.equal(prior[95],'readerpass');
  assert.equal(linked[95],'27345361d3968c1a941b719c58e548dea77e7e3de0641b277c9bc8eee96eddfe');
  console.log('Two fresh Linux x64 builds matched, linked SHA256',
    Object.fromEntries(programs.map(k => [k,digest(second.binaries[k])])));
  if (focused) {
    console.log('Focused scanner and stage reproduction passed. Full --bridge confirmation pending.');
    return 'classify verified';
  }
  console.log('Each reproduced 249 objects, 33 scope and raw bootstrap pairs, 378 parser and 319 prefix rejections, native reader bytes and 174 reader and 237 whitespace and 79 token and 95 field and 113 decimal and 147 number and 154 limit-prefix and 138 fixup lowering rejections');
  fixtures.forEach((row,i) => { row[3] = second.objects[i]; });
  console.log('Reproduction parent CPU us and peak KiB',process.cpuUsage(),process.resourceUsage().maxRSS);
  return second.reader;
}

module.exports = { reproduce };
