'use strict';
// This stack runs the #99 candidate corpus by default. Keep its explicit command working.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const t = require('../../runelle/types');
const abi = require('../../runelle/abi');
const candidate = process.argv[2] === '--candidate';
assert.ok(process.argv.length === 2 || (candidate && process.argv.length === 3));
const fault = (fn, code) => assert.throws(fn, e => e.detail?.code === code);

// Independent, fixed decimal and LE goldens. No expected value comes from the codec.
for (const [value, hex] of [
  [-9223372036854775808n, '0000000000000080'],
  [9223372036854775807n, 'ffffffffffffff7f'],
  [9007199254740993n, '0100000000002000'],
  [2147483648n, '0000008000000000'],
]) {
  assert.equal(Buffer.from(t.encodePrimitiveBytes('Int64', value)).toString('hex'), hex);
  assert.equal(t.decodePrimitiveBytes('Int64', Buffer.from(hex, 'hex')), value);
}
assert.equal(t.checkedAdd('Int64', 9007199254740993n, -9007199254740992n), 1n);
fault(() => t.checkedAdd('Int64', 9223372036854775807n, 1n), 'Overflow');
fault(() => t.checkedAdd('Int64', -9223372036854775808n, -1n), 'Underflow');
fault(() => t.checkedCast('Int64', 'Int32', 2147483648n), 'Overflow');
fault(() => t.checkedCast('Int64', 'Float64', 9007199254740993n), 'Precision');
fault(() => t.checkedCast('Float64', 'Int64', 0.5), 'Precision');
fault(() => t.checkedFloatDiv('Float64', 1, -0), 'Division');
fault(() => t.normalizeFloat('Float64', NaN), 'FloatNaN');
fault(() => t.normalizeFloat('Float64', Infinity), 'FloatInfinity');
assert.ok(Object.is(t.normalizeFloat('Float64', -0), 0));
assert.equal(t.checkedFloatAdd('Float64', 1, 2 ** -53), 1);
assert.equal(t.checkedFloatDiv('Float64', 2 ** -1022, 2), 2 ** -1023);

const result = { kind: 'struct', name: 'RnResultV1', fields: [
  {name:'version',type:'UInt32'}, {name:'status',type:'UInt32'}, {name:'bits',type:'UInt64'}
]};
for (const target of ['x86_64-unknown-linux-gnu','arm64-apple-darwin','wasm32-unknown-unknown']) {
  const layout = abi.computeAbiLayout(result, target);
  assert.deepEqual([layout.size, layout.align, ...layout.fields.map(f => f.offset)], [16,8,0,4,8]);
  const wire = abi.marshalStruct(result, {version:1, status:0, bits:2147483648n}, target);
  assert.equal(Buffer.from(wire).toString('hex'), '01000000000000000000008000000000');
  if (process.env.RN_STATIC_C === '1') {
    const c = spawnSync('clang', ['-target',target,'-std=c11','-ffreestanding','-fsyntax-only','-x','c','-'],
      {input:abi.emitCHeader([result], {target,freestanding:true}),encoding:'utf8'});
    assert.equal(c.status, 0, String(c.error || c.stderr));
  }
}
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-numeric-'));
const file = path.join(dir, 'case.runelle');
let calls = 0;
function exercise(source, check, run) {
  fs.writeFileSync(file, source);
  for (const [cmd, want] of [['check',check],['run',run]]) {
    const p = spawnSync(process.execPath, [path.resolve(__dirname,'../../cli.js'),cmd,file,'--format','json'],
      {encoding:'utf8',timeout:5000});
    const out = JSON.parse(p.stdout || p.stderr);
    const ok = want === 'OK' || typeof want !== 'string';
    assert.deepEqual([p.status,out.ok,out.ok ? out.result : out.diagnostic.code],
      [ok ? 0 : 1,ok,want], cmd + ' ' + source + ' ' + JSON.stringify(out));
    calls++;
  }
}
try {
  exercise('program return add(2147483647,1)', 'OK', 'Overflow');
  exercise('program return 2147483648','Range','Range');
  exercise('program fn add64(x:Int)->Int{return x} return add64(5)','OK',5);
  exercise('program fn f(x:Int64)->Int{return 1} return 0','Type','Type');
  for (const [body, check, run = check] of [
    ['return narrow64(add64(i64(9007199254740993),i64(-9007199254740992)))','OK',1],
    ['fn inc(x:Int64)->Int64{return add64(x,i64(1))} return narrow64(inc(widen64(-1)))','OK',0],
    ['return narrow64(i64(2147483648))','OK','Overflow'],
    ['return narrow64(add64(i64(9223372036854775807),i64(1)))','OK','Overflow'],
    ['return narrow64(add64(i64(-9223372036854775808),i64(-1)))','OK','Overflow'],
    ['return narrow64(i64(9223372036854775808))','Range'],
    ['return narrow64(add64(i64(1),1))','Type'],
    ['return i64(1)','ScalarRoot'],
    ['return if false { narrow64(i64(2147483648)) } else { 4 }','OK',4],
    ['return narrow64(add64(add64(i64(9223372036854775807),i64(1)),widen64(div(1,0))))','OK','Overflow'],
    ...[9996,9997].map(n => ['fn f(x:Int64,i:Int)->Int64{return x} return narrow64(repeat('+n+',i64(0),f))','OK',n===9996?0:'Limit']),
  ]) exercise('program numeric_v1 '+body, check, run);
  fs.writeFileSync(file, 'program numeric_v1\nreturn narrow64(\n add64(i64(9223372036854775807),i64(1)))');
  for (const json of [false,true]) {
    const args = [path.resolve(__dirname,'../../cli.js'),'run',file];
    if (json) args.push('--format','json');
    const p = spawnSync(process.execPath, args, {encoding:'utf8',timeout:5000});
    assert.equal(p.status,1);
    const output = (p.stdout || p.stderr).trim();
    if (json) assert.deepEqual(JSON.parse(output).diagnostic, {code:'Overflow',message:'Overflow',line:3});
    else assert.equal(output,'Overflow');
    calls++;
  }
} finally {
  fs.rmSync(dir, {recursive:true,force:true});
}
console.log('Library goldens and '+calls+' CLI checks passed (candidate).');
