'use strict';
// Manual differential for two trusted, locally built compilers. No shared cache.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync, spawnSync} = require('node:child_process');
const assert = require('node:assert/strict');
const {performance} = require('node:perf_hooks');
const debuggerKit = require('./stage6-debugger.js');
const [before, after, original, mode] = process.argv.slice(2);
assert(before && after && original && (!mode || mode === '--time'),
  'node tools/ci/stage6-factor-compare.js baseline candidate original-source [--time]');
const compilers = [before, after].map(s => path.resolve(s));
const root = path.resolve(__dirname, '../..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rc6-factor-'));
const options = {cwd:tmp, timeout:30000, maxBuffer:16<<20};
const outputs = [0,1].map(i => path.join(tmp,i+'.o'));
function build(i, args) {
  fs.rmSync(outputs[i], {force:true});
  const start = performance.now();
  execFileSync(compilers[i], [...args,'-o',outputs[i]],options);
  return performance.now()-start;
}
let matches=0;
function compare(args) {
  build(0,args);
  build(1,args);
  assert.deepEqual(fs.readFileSync(outputs[0]),fs.readFileSync(outputs[1]),args.join(' '));
  matches++;
}
function paired(input) {
  const args = [input];
  compare(args);
  const expected = fs.readFileSync(outputs[0]);
  const pairs = [];
  for (let round=0; round<10; ++round) {
    const times=[];
    for(const i of [round%2,1-round%2]) {
      times[i] = build(i,args);
      assert.deepEqual(fs.readFileSync(outputs[i]),expected);
    }
    pairs.push(times);
  }
  console.log(JSON.stringify({input:path.basename(input),milliseconds:pairs}));
}
try {
  const app = path.join(root,'tools/stage6/runelle2-cli.runelle');
  if (mode) {
    paired(path.resolve(original));
    paired(app);
  } else {
    compare([path.resolve(original)]);
    compare([path.join(root,'bootstrap/linux/x64/stage6/runellec6-selfhost.runelle')]);
    compare([app]);
    const examples = path.join(root,'examples/stage6');
    const files = [examples,path.join(examples,'ergonomics')].flatMap(dir =>
      fs.readdirSync(dir).filter(f=>f.endsWith('.runelle') && (dir!==examples || /^[0-9][0-9]_/.test(f))).map(f=>path.join(dir,f)));
    assert.equal(files.length,13);
    for(const target of ['x64-elf','win64-coff','arm64-elf','arm64-macho']) {
      for(const flags of [[],['-g'],['-g','-O0']]) {
        for(const file of files) compare([file,'--target',target,...flags]);
      }
      const hashes = compilers.map(rc=>debuggerKit.emit(rc,target,tmp,process.env,tmp));
      assert.deepEqual(hashes[0],hashes[1]);
      matches += Object.keys(hashes[0]).length;
    }
    for(const target of ['wasm32','spirv','ptx']) {
      for(const name of ['score','f32','f64']) {
        const kit = target==='spirv' && name!=='score' ? 'spirv-kit' : 'ptx-kit';
        compare([path.join(root,'tools/stage6',kit,name+'.runelle'),'--target',target]);
      }
    }
    const bad = path.join(tmp,'bad.runelle');
    for (const text of ['return missing','return bad()','let a=1 a=2','let =3','return (4','return }']) {
      fs.writeFileSync(bad,'program fn main()->i64{'+text+'}');
      const errors = compilers.map(rc=>{
        const p = spawnSync(rc,[bad],options);
        assert.equal(p.status,2);
        assert.equal(p.stdout.length,0);
        return p.stderr;
      });
      assert.deepEqual(errors[0],errors[1]);
    }
    console.log({matches,diagnostics:6});
  }
} finally {
  fs.rmSync(tmp,{recursive:true,force:true});
}
