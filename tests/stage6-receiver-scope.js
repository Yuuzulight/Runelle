'use strict';
// node tests/stage6-receiver-scope.js <stage6 compiler> <runtime object>
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');
const [compiler, runtime] = process.argv.slice(2);
assert.ok(compiler && runtime);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-scope-'));
const options = { encoding:'utf8', timeout:10000 };
let accepted = 0, rejected = 0;
function check(name, text, expected, flags=[]) {
  const file = path.join(dir, name);
  fs.writeFileSync(file+'.runelle', text);
  const result = spawnSync(compiler, [file+'.runelle', ...flags, '-o', file+'.o'], options);
  if (expected === undefined) {
    assert.equal(result.status, 2, name + ' must reject: ' + result.stderr);
    assert.equal(fs.existsSync(file+'.o'), false, name);
    rejected++;
    return;
  }
  assert.equal(result.status, 0, name + ': ' + result.stderr);
  const code = execFileSync('objdump',['-d',file+'.o'],options);
  assert.doesNotMatch(code,/\b(?:call|jmp)q?\s+\*/);
  execFileSync('gcc',['-no-pie',file+'.o',runtime,'-o',file],options);
  assert.equal(execFileSync(file,[],options),expected,name);
  accepted++;
}

const source = fs.readFileSync(path.join(__dirname,'../examples/stage6/ergonomics/receiver_scope.runelle'),'utf8');
const output = 'spread=11\n';
try {
  check('plain',source,output);
  check('spell',source.replace(/\b(program|struct|fn|let|geis)\b/g,
    word=>({program:'spell',struct:'form',fn:'art',let:'bind',geis:'ward'})[word]),output);
  assert.deepEqual(fs.readFileSync(path.join(dir,'spell.o')), fs.readFileSync(path.join(dir,'plain.o')));
  check('debug',source,output,['-g']);
  check('baseline',source,output,['-O0']);
  check('both',source,output,['-g','-O0']);
  check('no_param',source.replace('|amount:i64|','||').replace('quote(amount)','quote(65i64)')
    .replace('adjust(p.bytes[0])','adjust()'),output);
  for (const [name,before,after] of [
    ['member','return adjust','let x = adjust.__env return adjust'],
    ['alias','return adjust','let x = adjust return adjust'],
    ['write','return adjust','adjust = 0i64 return adjust'],
    ['too_few','adjust(p.bytes[0])','adjust()'],
    ['wrong_lane','adjust(p.bytes[0])','adjust(65u64)'],
    ['no_capture','chosen.quote(amount)','amount'],
    ['extra','using adjust','let y = 1i64 using adjust'],
    ['escape','return 0i64','return adjust(0i64)'],
    ['recapture','return adjust','let x = || -> i64 { adjust(2i64) } return adjust'],
    ['collision','fn main()', 'fn __clos_0()->i64 {return 0i64} fn main()'],
    ['two','amount:i64','amount:i64, other:i64'],
    ['result','chosen.quote(amount)','chosen.quote(amount)==1i64'],
    ['direct','return adjust','return __clos_0(0i64,1i64,2i64) return adjust'],
    ['ordinary','using adjust','let adjust'],
  ]) {
    assert.ok(source.includes(before));
    let changed = source.replace(before,after);
    if (name==='extra') changed=changed.replace('quote(amount)','quote(amount+y)');
    check(name,changed);
  }
  console.log({accepted,rejected});
} finally {
  fs.rmSync(dir,{recursive:true,force:true});
}
