'use strict';
// Closed corpus only. No user-provided source, file or executable arguments.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {join} = require('node:path');
const {execFileSync} = require('node:child_process');
const hash = b => require('node:crypto').createHash('sha256').update(b).digest('hex');
const {graph,graphs,graphs16} = require('../module-graph/graphs');
const {parse,run} = require('../../../runelle/pure');
const {lowerModulesWithConstants,lower} = require('../../scalar');
const {fromScalarIR} = require('../../../ir/schema');
const {lowerRepeats,lowerModule16} = require('../typed-slots');
const {object} = require('../../x64');
const {inspect,linked} = require('../module-runes-win64/verify');
const {oracle} = require('../module-runes-win64/oracle');
const win = process.platform==='win32';
assert.equal(process.arch,'x64');
assert(win || process.platform==='linux');
const wide = process.argv[3]==='--module16';
const platform = win?'--windows-x64':'--offline';
assert.deepEqual(process.argv.slice(2),wide?[platform,'--module16']:[platform]);

// Unlike the raw Windows writer, the #342 profile has eight frames at most.
function compile(entry,libs,extended=false) {
  const ir = lowerModulesWithConstants(entry,libs);
  if (extended) lowerModule16(entry,libs);
  else lowerRepeats(fromScalarIR(ir));
  return {ir,obj:object(ir)};
}

// Independently construct a one-unit control using only the shape and mode.
// No graph source, resolved names or compiler-generated IDs enter this path.
function control(name) {
  if (name==='fanout') {
    const defs = ['fn base()->Int{return 0}'];
    let x = 'base()';
    for (let i=1;i<=8;i++) {
      defs.push('fn triple'+i+'()->Int{return add('+x+',add('+x+','+x+'))}');
      x = 'triple'+i+'()';
    }
    return 'program '+defs.join(' ')+' return '+x;
  }
  const [s,l,r,mode] = name.split('-');
  const fail = mode==='division' || mode==='overflow';
  const bodies = [];
  function make(expr) {
    const fn = 'f'+bodies.length;
    bodies.push('fn '+fn+'()->Int{return '+expr+'}');
    return fn+'()';
  }
  function chain(start,n,k) {
    for (let i=0;i<n;i++) start = make('add('+start+','+k+')');
    return start;
  }
  const base = chain(make('if true {6} else {div(1,0)}'),Number(s),2);
  const a = make('div('+chain(base,Number(l),3)+','+(fail?0:2)+')');
  const west = make('if true {'+a+'} else {0}');
  const b = make('add('+chain(base,Number(r),5)+','+(fail?2147483647:1)+')');
  const east = make('if true {'+b+'} else {0}');
  const args = mode==='overflow' || (mode==='bool' && Number(l)>0) ? [east,west] : [west,east];
  return 'program '+bodies.join(' ')+' return '+(mode==='bool'?'lt':'sub')+'('+args.join(',')+')';
}

function reject() {
  const {entry,libs} = graph(0,0,0,'int');
  const [seed,a,b,l,r] = libs;
  const compilers = [parse,compile];
  if (wide) compilers.push((entry,libs) => compile(entry,libs,true));
  for (const [root,units,code,ref] of [
    [entry,[seed,a,l,r],'MissingModule','tax.rate'],
    [entry,[seed,a,b,l,r,seed],'DuplicateModule'],
    ['program import Tax.rate import tax.rate return rate()',[seed,a,b],'DuplicateImport'],
    ['program import Seed.n return 1',[seed],'MissingExport','Seed.n'],
    ['program import Left.rate return 1',[seed,a,l],'PrivateExport','Left.rate'],
    [entry,['domain Seed access Right.east export art seed()->Int{return 6}',a,b,l,r],'ModuleCycle','Seed.seed'],
    [entry,['domain Seed rune n:Int=n; export art seed()->Int{return n}',a,b,l,r],'ConstantCycle'],
    [entry,['domain Seed rune n:Bool=6; export art seed()->Int{return 6}',a,b,l,r],'ConstantType'],
    [entry,['domain Seed export art seed()->Bool{return true}',a,b,l,r],'Type'],
  ]) {
    for (const fn of compilers) for (const order of [units,[...units].reverse()]) {
      assert.throws(() => fn(root,order),e => e.detail?.code===code && (!ref || e.detail.reference===ref),code);
    }
  }
  const big = graph(3,0,0,'int');
  assert.equal(run(big.entry,undefined,big.libs),big.want);
  assert.throws(() => compile(big.entry,big.libs),/eight functions/);
  if (wide) {
    const root = 'program import A.f return f()';
    const chain = Array.from({length:11},(_,i) =>
      'fn helper'+i+'()->Int{return '+(i?'helper'+(i-1)+'()':'0')+'}');
    const deep = 'module A '+chain.join(' ')+' export fn f()->Int{return helper10()}';
    const many = 'module A '+Array.from({length:15},(_,i) =>
      'fn h'+i+'()->Int{return 1}').join(' ')+' export fn f()->Int{return 2}';
    assert.throws(() => compile(root,[deep],true),/depth exceeds 12/);
    assert.throws(() => compile(root,[many],true),/at most 16 functions/);
  }
}

// Independent stack accounting for these zero-argument scalar bodies only.
// A full frame includes the return address and saved rbp. Binary expressions
// retain the left word while evaluating the right, then push both words.
function stackBytes(ir) {
  const peaks = [];
  function peak([op,,k,args]) {
    if (op==='const') return 0;
    if (op==='call') {
      assert.equal(args.length,0);
      assert(Number.isInteger(peaks[k]));
      return peaks[k];
    }
    if (op==='if') return Math.max(...args.map(peak));
    assert(['lt','add','sub','div'].includes(op));
    return Math.max(16,peak(args[0]),8+peak(args[1]));
  }
  for (const [params,,body] of ir) {
    assert.equal(params.length,0);
    peaks.push(16+peak(body));
  }
  return Math.max(...peaks);
}

function prepare(cwd,extended) {
  const build = (entry,libs) => compile(entry,libs,extended);
  let peak = 0;
  const rows = [];
  let orders = 0;
  for (const {name,entry,libs,want} of (extended?graphs16:graphs)()) {
    const inline = control(name);
    for (const [source,units] of [[entry,libs],[inline,[]]]) {
      if (typeof want==='string') assert.throws(() => run(source,undefined,units),e => e.detail?.code===want);
      else assert.equal(run(source,undefined,units),want);
    }
    const {ir,obj} = build(entry,libs);
    if (extended) assert.throws(() => compile(entry,libs),/eight functions/);
    else if (wide) assert.deepEqual(compile(entry,libs,true),{ir,obj});
    peak = Math.max(peak,stackBytes(ir));
    assert.deepEqual(ir,lower(inline));
    const type = ir.at(-1)[1];
    assert.equal(type,typeof want==='boolean'?'Bool':'Int');
    for (let i=0;i<libs.length;i++) {
      const order = libs.slice(i).concat(libs.slice(0,i)).reverse();
      assert.deepEqual(build(entry,order),{ir,obj});
    }
    orders += libs.length+1;
    const code = inspect(obj);
    if (!win) assert.deepEqual(code,oracle(cwd,inline));
    assert(code.length<=65536);
    const word = want==='Limit'?2147483650n:want==='Overflow'?2147483648n:want==='Division'?2147483649n:BigInt(want);
    rows.push({name,type,want,word,code,obj});
  }
  assert.equal(rows.length,extended?33:40);
  assert.equal(orders,extended?410:300);
  assert.equal(peak,extended?288:120);
  const digest = hash(JSON.stringify(rows.map(x => [x.name,x.type,x.want,hash(x.obj)])));
  console.log(rows.length,'graphs',orders,'orders',peak,'peak bytes, COFF and result digest',digest);
  assert.equal(digest,extended?'918c6ddd3dc7b7c9ca77c493d8f479864aeb0c75822a5c53d2af3b10501babf9':'6d1e6508475ab53b9b8d35e7f290eb2247d60b1fae6a164ce325ffc8a989f293');
  return rows;
}

function replay(cwd,rows) {
  const env = {...process.env};
  for (const key of Object.keys(env)) if (/^(LINK|_LINK_|RUNELLE_LINK|RUNELLE_KERNEL32)$/i.test(key)) delete env[key];
  const {link,lib} = require('../../windows-toolchain').resolveWindowsToolchain(env);
  console.log({link,lib});
  const opts = {cwd,env,windowsHide:true,timeout:15000,maxBuffer:262144};
  const path = join(cwd,'job.exe');
  function build() {
    execFileSync(link,['/nologo','/nodefaultlib','/entry:start','/subsystem:console','/machine:x64',
      '/incremental:no','/Brepro','/WX','/out:job.exe','job.obj',lib],opts);
    return fs.readFileSync(path);
  }
  for (const {name,type,want,word,obj,code} of rows) {
    fs.writeFileSync(join(cwd,'job.obj'),obj);
    const pe = build();
    linked(pe,code);
    assert.deepEqual(build(),pe);
    assert.deepEqual(fs.readFileSync(path),pe);
    const output = execFileSync(path,[],opts);
    assert.equal(output.length,8);
    assert.equal(output.readBigInt64LE(),word);
    console.log(name,type,want,'PE',hash(pe),'word',word.toString());
  }
  console.log(rows.length,'Windows x64 graph results matched');
}

const cwd = fs.mkdtempSync(join(require('node:os').tmpdir(),'rn-graph-'));
try {
  reject();
  const original = prepare(cwd,false);
  const rows = wide ? prepare(cwd,true) : original;
  if (win) replay(cwd,rows);
} finally {
  fs.rmSync(cwd,{recursive:true,force:true});
}
