'use strict';
// Fixed local corpus only. No source, output or executable path arguments.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { run } = require('../../../runelle/pure');
const { lower, lowerModulesWithConstants } = require('../../scalar');
const { compile, compileModulesWithConstants } = require('../linux-x64');
const { assembly } = require('../reference');
const { validate, linked } = require('../form-object-check');
const cases = require('./cases');

if (process.argv.length !== 3 || process.argv[2] !== '--linux-x64' ||
    process.platform !== 'linux' || process.arch !== 'x64') throw Error('Requires --linux-x64 on Linux x64');

const cwd = fs.mkdtempSync('/tmp/runelle-module-runes-');
const read = file => fs.readFileSync(path.join(cwd,file));
const tool = (name, args, input) => execFileSync(name,args,{
  cwd, input, env:{PATH:'/usr/bin:/bin', LC_ALL:'C', TMPDIR:cwd},
  timeout:5000, killSignal:'SIGKILL', maxBuffer:262144,
});
try {
  tool('cc',['-std=c11','-Wall','-Werror','-c','-x','c','-','-o','host.o'],`
#include <stdint.h>
#include <stdio.h>
extern int64_t execute(void);
int main(void) {
  int64_t result = execute();
  return fwrite(&result, sizeof result, 1, stdout) != 1;
}
`);
  for (const {entry, libs, inline, want} of cases) {
    const oracle = lower(inline);
    assert.deepEqual(lowerModulesWithConstants(entry,libs),oracle);
    if (want === 'Overflow') assert.throws(() => run(entry,undefined,libs), e => e.detail?.code === want);
    else assert.equal(run(entry,undefined,libs),want);
    const actual = compileModulesWithConstants(entry,libs,'linux-x64');
    assert.deepEqual(actual, compile(inline,'linux-x64'));
    tool('as',['--64','-o','ref.o'],assembly(oracle));
    tool('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
    const code = read('ref.bin');
    validate(actual.object,code);
    fs.writeFileSync(path.join(cwd,'app.o'),actual.object);
    tool('cc',['host.o','app.o','-Wl,-z,noexecstack,--fatal-warnings','-o','app']);
    linked(read('app'),tool('readelf',['-W','-S','-s','app']).toString(),
      tool('objdump',['-h','-t','app']).toString(),code);
    const result = tool('./app',[]);
    assert.equal(result.length,8);
    assert.equal(result.readBigInt64LE(),want === 'Overflow' ? 2147483648n : BigInt(want));
    console.log(actual.type, want, actual.object.length, 'ELF bytes');
  }
} finally {
  fs.rmSync(cwd,{recursive:true,force:true});
}
