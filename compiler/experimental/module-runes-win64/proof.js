'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {join} = require('node:path');
const {execFileSync,spawnSync} = require('node:child_process');
const hash = b => require('node:crypto').createHash('sha256').update(b).digest('hex');
const {lowerModulesWithConstants,lower} = require('../../scalar');
const {object} = require('../../x64');
const {run} = require('../../../runelle/pure');
const {inspect,linked} = require('./verify');
const cases = require('./cases');
const pins = [
  '5b389ddbaf8256d5a77e643942d1ea6e48b49baed08242f3d23b75f85550cdd7',
  '437b62eede5f8b2be253480c7fc79f99125e1290ff25ee8b4a689f26717dcfea',
  'ce3319bdcc7591879b5cff3b9231b11f7fd4f84e9959d670d5895a103ec4f6b3',
  'f5e4b1d205a22c903601993f30707dbc191274d51b5d183c7e1f2ccf6a0c903d',
  '138df9060991d6a36f26cc9d49285d362135f477c56c37e9005495e47eb0dd39',
];
const win = process.platform==='win32';
assert.equal(process.arch,'x64');
assert(win || process.platform==='linux');
assert.deepEqual(process.argv.slice(2),[win?'--windows-x64':'--offline']);
assert.equal(cases.length,pins.length);
const compile = (entry,libs) => object(lowerModulesWithConstants(entry,libs));
const cwd = fs.mkdtempSync(join(require('node:os').tmpdir(),'rn-mod-'));
const file = name => join(cwd,name);
const env = {...process.env};
for (const k of Object.keys(env)) if (/^(LINK|_LINK_|RUNELLE_LINK|RUNELLE_KERNEL32)$/i.test(k)) delete env[k];
const opts = {cwd,env,timeout:15000,windowsHide:true,maxBuffer:262144};
function replay(obj,code,want,tools) {
  fs.writeFileSync(file('job.obj'),obj);
  const path = file('job.exe');
  const link = () => {
    execFileSync(tools.link,['/nologo','/nodefaultlib','/entry:start','/subsystem:console',
      '/machine:x64','/incremental:no','/Brepro','/WX','/out:job.exe','job.obj',tools.lib],opts);
    return fs.readFileSync(path);
  };
  const pe = link();
  linked(pe,code);
  assert.deepEqual(link(),pe);
  const changed = Buffer.from(pe);
  const at = pe.indexOf(code.subarray(0,64));
  assert(at>=0);
  changed[at] ^= 1;
  assert.throws(() => linked(changed,code),assert.AssertionError);
  assert.deepEqual(fs.readFileSync(path),pe);
  const output = execFileSync(path,[],opts);
  assert.equal(output.length,8);
  const word = want==='Overflow'?2147483648n:want==='Division'?2147483649n:BigInt(want);
  assert.equal(output.readBigInt64LE(),word);
  console.log('PE',hash(pe),'result',word.toString());
}
function cli(mode,args,expected) {
  const result = spawnSync(process.execPath,[require.resolve('../../../cli'),mode,...args],
    {...opts,encoding:'utf8'});
  console.log(mode,result.status,(result.stdout+result.stderr).trim());
  assert.equal(result.status,expected instanceof RegExp?1:0);
  if (expected instanceof RegExp) assert.match(result.stderr,expected);
  else assert.equal(result.stdout.trim(),expected);
}
try {
  const [entry,rates,pricing] = ['entry','rates','pricing'].map(n => join(__dirname,'../module-runes',n+'.runelle'));
  cli('check-modules',[entry,pricing,rates],'OK');
  cli('run-modules',[entry,rates,pricing],'47');
  cli('native',[entry],/UnsupportedModules/);
  cli('build',[entry,file('stock.exe')],win?/Requires macOS/:/UnsupportedModules/);
  assert(!fs.existsSync(file('stock.exe')));
  const fn = 'export fn f()->Int{return 1}';
  for (const [units,fault] of [
    [['module A import B.g '+fn,'module B import A.f export fn g()->Int{return 2}'],'ModuleCycle'],
    [['module A const n:Int=n; '+fn],'ConstantCycle'],
    [['module A const n:Bool=1; '+fn],'ConstantType'],
    [['module A const f:Int=1;'],'MissingExport'],
    [['module A fn f()->Int{return 1}'],'PrivateExport'],
    [['module A const n:Bool=true; export fn f()->Int{return n}'],'Type'],
    [['domain A export art f()->Int geis true {return 1}'],'UnsupportedContracts'],
  ]) assert.throws(() => compile('program import A.f return f()',units),e => e.detail?.code===fault,fault);
  const tools = win && require('../../windows-toolchain').resolveWindowsToolchain(env);
  if (win) console.log(tools);
  for (const [i,{entry,libs,inline,want}] of cases.entries()) {
    if (typeof want==='string') assert.throws(() => run(entry,undefined,libs),e => e.detail?.code===want);
    else assert.equal(run(entry,undefined,libs),want);
    const obj = compile(entry,libs);
    assert.deepEqual(obj,compile(entry,[...libs].reverse()));
    assert.deepEqual(obj,object(lower(inline)));
    const code = inspect(obj);
    const bad = Buffer.from(obj);
    bad[60+code.length] ^= 1;
    assert.throws(() => inspect(bad),assert.AssertionError);
    if (!win) assert.deepEqual(code,require('./oracle').oracle(cwd,inline));
    assert.equal(hash(obj),pins[i]);
    console.log('COFF',hash(obj),'expected',want);
    if (win) replay(obj,code,want,tools);
  }
} finally {
  fs.rmSync(cwd,{recursive:true,force:true});
}
