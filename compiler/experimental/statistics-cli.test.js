'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawnSync } = require('node:child_process');
const statisticsTestEnv = require('./statistics-test-env');
const { prepare, result, runStatistics, verifyImage } = require('./statistics-cli');
const { statistics, ascii, bounds } = require('./form-module-cases');
const { texts, textRecord } = require('./form-win64-text');
const { objectText } = require('./form-win64-proof');
const root = path.resolve(__dirname,'../..');
const paths = ['examples/statistics/digits.runelle','stdlib/ascii.runelle','stdlib/bounds.runelle']
  .map(p => path.join(root,p));
const [entry,...libraries] = paths;
const command = 'experimental-win64-statistics';
const supported = process.platform === 'win32' && process.arch === 'x64';
const sources = [statistics,ascii,bounds];
function workspace(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(),'statistics cli '));
  t.after(() => fs.rmSync(cwd,{recursive:true,force:true}));
  function invoke(args, env = {}) {
    const p = spawnSync(process.execPath,[path.join(root,'cli.js'),...args],{
      cwd, encoding:'utf8', timeout:90000, env:statisticsTestEnv({ TMP:cwd, TEMP:cwd, ...env })
    });
    if (p.error) throw p.error;
    return p;
  }
  return { cwd, invoke };
}
function refused(invoke,args,code,env) {
  const p = invoke(['--format=json',command,...args],env);
  assert.equal(p.status,1,p.stdout+p.stderr);
  const d = JSON.parse(p.stdout);
  assert.equal(d.command,command);
  assert.equal(d.ok,false);
  assert.equal(d.diagnostic.code,code,p.stdout);
}

test('only the exact statistics graph and ordered libraries can reach compilation',()=>{
  const input = Buffer.alloc(1);
  for (const s of [[statistics,ascii],[statistics,bounds,ascii],[statistics,ascii,bounds,ascii],
    ['program return 1',ascii,bounds],[statistics.replace('digits=','Digits='),ascii,bounds],
    [statistics,ascii.replace('48,58','47,58'),bounds],[statistics,ascii,bounds+' ']])
    assert.throws(()=>prepare(s,input),/UnsupportedStatisticsSource/);
  assert.throws(()=>prepare(sources,Buffer.alloc(257)),e=>e.detail?.code==='InputLimit');
  assert.throws(()=>prepare(sources,undefined),e=>e.detail?.code==='MissingInput');
  const p = prepare(sources.map(s=>s.replaceAll('\n','\r\n')),input);
  for (const [i,obj] of [p.object,p.foldObject].entries()) {
    const copy = Buffer.from(obj);
    copy[20]^=1;
    assert.throws(()=>objectText(copy,i===1));
  }
  assert.throws(()=>verifyImage(Buffer.alloc(256),'',p.codes));
});

test('the caller is independent of input and refuses damaged output before returning text',()=>{
  let first;
  for (const f of texts.filter(f=>!f.values)) {
    const p = prepare(sources,f.input);
    first??=p;
    for(const k of ['host','codes','witness','object','foldObject'])assert.deepEqual(p[k],first[k]);
    const good = textRecord(f,10000);
    assert.equal(result(good,p),f.value);
    for(const i of [0,4,8,143,144,155,160,168,176,239]) {
      const bad = Buffer.from(good);
      bad[i]^=1;
      assert.throws(()=>result(bad,p));
    }
    assert.throws(()=>result(good.subarray(0,239),p));
  }
});

test('explicit invocation rejects missing input, extra options and unsupported targets',t=>{
  const {invoke} = workspace(t);
  const args = [entry,'--input','data.bin',...libraries];
  for (const bad of [[],[entry,...libraries],args.slice(0,-1),[...args,'--native'],
    [...args,'--target','windows-x64'],[entry,'--input','--format=json',...libraries]])
    refused(invoke,bad,'Usage');
  if(!supported){
    refused(invoke,args,'UnsupportedTarget');
    assert.throws(()=>runStatistics(sources,Buffer.alloc(0)),/UnsupportedTarget/);
  }
});

test('run-modules remains interpreted and the experimental invocation has no fallback',t=>{
  const {cwd,invoke} = workspace(t);
  const args = [entry,'--input','data.bin',...libraries];
  const input = path.join(cwd,'data.bin');
  const fixtures = texts.filter(f=>!f.values && [0,1,16,17,35,255,256].includes(f.input.length));
  for(const f of fixtures){
    fs.writeFileSync(input,f.input);
    const reference = invoke(['run-modules',...args],{RUNELLE_LINK:'ignored'});
    assert.equal(reference.status,0,reference.stderr);
    assert.equal(reference.stdout.trim(),f.value);
    if(!supported)continue;
    const json = f.input.length===35;
    const native = invoke([command,...args,...(json?['--format=json']:[])]);
    assert.equal(native.status,0,native.stdout+native.stderr);
    if(json)assert.deepEqual(JSON.parse(native.stdout),{schemaVersion:'1.0',command,ok:true,exitCode:0,result:f.value});
    else assert.equal(native.stdout,reference.stdout);
    assert.deepEqual(fs.readdirSync(cwd).filter(n=>n.startsWith('runelle-statistics-')),[]);
    console.log('Native parity',f.value);
  }
  if(!supported)return;
  refused(invoke,args,'UnsupportedToolchainOverride',{RUNELLE_LINK:'unavailable'});
  refused(invoke,args,'UnsupportedToolchainOverride',{RUNELLE_KERNEL32:'unavailable'});
  refused(invoke,[entry,'--input','data.bin',...libraries.slice().reverse()],'UnsupportedStatisticsSource');
  fs.writeFileSync(path.join(cwd,'other.runelle'),'program return 42');
  refused(invoke,['other.runelle',...args.slice(1)],'UnsupportedStatisticsSource');
  fs.writeFileSync(input,Buffer.alloc(257));
  refused(invoke,args,'InputLimit');
});

test('in-memory PE checks refuse changed leaves, entry and ambiguous symbols without execution',()=>{
  // Structural test bytes only. Never write or run this buffer.
  const { codes } = prepare(sources,Buffer.alloc(0));
  const pe = Buffer.alloc(1536), header = 128, opt = header+24, section = opt+240;
  const u16 = (at,x)=>pe.writeUInt16LE(x,at), u32 = (at,x)=>pe.writeUInt32LE(x,at);
  pe.write('MZ'); u32(60,header); u32(header,0x4550);
  u16(header+4,0x8664); u16(header+6,1); u16(header+20,240);
  u16(opt,0x20b); u32(opt+16,0x1200); pe.writeBigUInt64LE(0x140000000n,opt+24);
  pe.write('.text',section); u32(section+8,1024); u32(section+12,0x1000);
  u32(section+16,1024); u32(section+20,512); u32(section+36,0x60000020);
  codes[0].copy(pe,512); codes[1].copy(pe,768); pe.write('4883e4f0',1024,'hex');
  const map = ['formleaf','formfold','start'].map((name,i)=>
    ' 0001:00000'+i+'00 '+name+' 0000000140001'+i+'00 f').join('\n');
  verifyImage(pe,map,codes);
  for(const index of [512,768,1024,opt+16,section+39]) {
    const changed = Buffer.from(pe);
    changed[index]^=128;
    assert.throws(()=>verifyImage(changed,map,codes));
  }
  assert.throws(()=>verifyImage(pe,map+'\n'+map,codes));
  assert.throws(()=>verifyImage(pe,map.replace('start','other'),codes));
});
