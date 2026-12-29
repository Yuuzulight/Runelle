'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');

const digest = bytes => createHash('sha256').update(bytes).digest('hex');

// No generation callback. Node stages only pinned inputs, then verifies
// the finished files after each isolated shell process has exited.
function reproduce(inputs,fixtures,rejected,invalid,scopeRows) {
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
      fs.writeFileSync(join(cwd,'lower.runelle'),fs.readFileSync(join(__dirname,'lower-reader.runelle')),{flag:'wx'});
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
      const binaries = {};
      for (const name of ['stage1','stage2','stage3','parse','root']) {
        binaries[name] = read(name);
        binaries[name+'.bin'] = read(name+'.bin');
      }
      const objects = fixtures.map(([,,root,expected,prefix],i) => {
        assert.deepEqual(read('good-'+i+'.tree'),prefix);
        const object = read('good-'+i+'.o');
        assert.deepEqual(object,expected);
        assert.deepEqual(object.subarray(549),root);
        return object;
      });
      // Neither the bootstrap output nor the scope record enters a linker.
      scopeRows.forEach(({tree,blob},i) => {
        assert.deepEqual(read('scope-'+i+'.tree'),tree);
        assert.deepEqual(read('direct-'+i+'.raw'),blob);
      });
      const reader = {raw:read('reader.stage3'),pass:read('lower.stage3')};
      // The complete experimental parser and the extracted probe begin with the
      // same three helper bodies after the 11-byte entry jump.
      assert.deepEqual(reader.raw.subarray(11,251),binaries['parse.bin'].subarray(11,251));
      return {binaries,objects,reader};
    } finally {
      fs.rmSync(cwd,{recursive:true,force:true});
    }
  }
  once(true); // A semantically harmless corpus change must fail before compilation.
  const first = once(), second = once();
  assert.deepEqual(first,second);
  assert.deepEqual(second.binaries.stage2,second.binaries.stage3);
  console.log('Two fresh Linux x64 builds matched, linked SHA256',
    Object.fromEntries(['stage1','stage2','stage3','parse','root'].map(k => [k,digest(second.binaries[k])])));
  console.log('Each reproduced 249 objects, 33 scope and raw bootstrap pairs, 378 parser and 319 prefix rejections');
  fixtures.forEach((row,i) => { row[3] = second.objects[i]; });
  return second.reader;
}

module.exports = { reproduce };
