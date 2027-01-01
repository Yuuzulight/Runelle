'use strict';
// Local qualification only. Both paths must point to trusted tools.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {join, isAbsolute} = require('node:path');
const {execFileSync, spawnSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const run = require('./engine-cases');
const [bin, shell] = process.argv.slice(2);
assert(bin && shell && isAbsolute(bin) && isAbsolute(shell),
  'Usage: node check-engines.js /absolute/prefix/bin /absolute/path/to/js128');
const exec = (exe,args) => execFileSync(exe,args,{timeout:15000});
const version = exec(shell,['--version']).toString().trim();
assert.match(version,/^JavaScript-C128\.\d+\.\d+$/);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const cli = join(bin,'runelle2'), rc = join(bin,'rc6');
const dir = fs.mkdtempSync(join(require('node:os').tmpdir(),'runelle-engine-'));
try {
  const fixtures = {};
  const target = ['--target','wasm32'];
  for (const [name,pin] of Object.entries(require('./engine-pins.json'))) {
    const src = join(__dirname,['arena','input'].includes(name)?'.':'../ptx-kit',name+'.runelle');
    assert.equal(hash(fs.readFileSync(src)),pin.source,src);
    const flags = [...target];
    if (name==='input') {
      const out = join(dir,'denied.wasm');
      const r = spawnSync(cli,['build',src,...target,'-o',out],{timeout:15000});
      assert.equal(r.status,2);
      assert.match(String(r.stderr)+r.stdout,/opt-in --wasm-input/);
      assert(!fs.existsSync(out));
      flags.push('--wasm-input');
    }
    exec(cli,['check',src,...flags]);
    const bytes = exec(rc,[...flags,src]);
    assert.equal(hash(bytes),pin.wasm,name);
    for (let i=0;i<2;i++) {
      const out = join(dir,name+i+'.wasm');
      exec(cli,['build',src,...flags,'-o',out]);
      assert.deepEqual(fs.readFileSync(out),bytes);
    }
    fixtures[name] = {bytes:Array.from(bytes)};
    if (['filter','matrix','tensor','window'].includes(name)) {
      // Existing independent integer oracles, without their optional compiler argument.
      const {input,expected} = require('../ptx-kit/'+name)();
      const signed = s => BigInt.asIntN(64,BigInt(s.slice(0,-3))).toString();
      assert.equal(input.length,257);
      assert.equal(expected.length,input.length);
      fixtures[name].rows = input.map((row,i)=>[row.map(signed),expected[i].map(signed)]);
    }
  }
  const payload = join(dir,'cases.json');
  fs.writeFileSync(payload,JSON.stringify(fixtures));
  assert.equal(hash(fs.readFileSync(payload)),'9f3f94599a261f72a2e63832c42faa50f50ee34f64130df49f1800abbd693e5d');
  const result = run(fixtures);
  for (let i=0;i<2;i++) {
    const output = exec(shell,[join(__dirname,'engine-cases.js'),payload]);
    assert.deepEqual(JSON.parse(output),result);
  }
  console.log(JSON.stringify({v8:process.versions.v8,spiderMonkey:version,
    hashes:[cli,rc,shell].map(p=>[p,hash(fs.readFileSync(p))]),result},null,2));
} finally {
  fs.rmSync(dir,{recursive:true,force:true});
}
