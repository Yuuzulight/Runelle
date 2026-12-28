'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { run } = require('./runelle/pure');
const { verify } = require('./runelle/verify');
const { replay } = require('./runelle/replay');
const { emitPure } = require('./compiler/pure');
const { emitRust } = require('./compiler/aot');
const { compileWasm } = require('./compiler/wasm');
const read = name => fs.readFileSync('examples/strings/'+name+'.runelle','utf8');
const literal = body => 'program strings return "'+body+'"';
const fail = (code,source) => assert.throws(() => run(source), e => e.detail?.code === code);
assert.equal(run(read('report')),'count=42/64 ok=true \u2713');
assert.equal(run(read('label')),'item #7');
assert.equal(run(literal('')),'');
assert.equal(run(literal('\\n\\t\\r\\"\\\\\\${n}')),'\n\t\r"\\${n}');
assert.equal(run(literal('\\u{0}\\u{10ffff}')), '\0\u{10ffff}');
assert.equal(run(literal('e\u0301')), 'e\u0301');
assert.equal(run('program strings fn f(a:Int,b:Bool)->String{return "${a}:${b}"} return f(-2147483648,false)'),'-2147483648:false');
assert.equal(run('program strings enum E(A:Int) return match(E.A(4)){A(x)->"${x}"}'),'4');
assert.equal(run('program strings collection C(String,1) return C().push("ok").at(0)'),'ok');
assert.equal(run('program struct String(n:Int) return String(3).n'),3);
assert.equal(run('program input Bytes strings fn f(x:Int)->String{return "${x}"} return f(byte(input(),0))',Buffer.from([255])),'255');
for (const bad of ['\\q','\\u{}','\\u{0000000}','\\u{zz}']) fail('StringEscape',literal(bad));
for (const bad of ['\ud800','\udfff','\\u{d800}','\\u{110000}']) fail('StringUnicode',literal(bad));
for (const bad of ['\n','\t','\0']) fail('StringControl',literal(bad));
fail('StringEnd','program strings return "unfinished');
for (const bad of ['${}','${x','${x.y}','${add(1,2)}','${process.exit()}']) fail('Interpolation',literal(bad));
fail('Unknown',literal('${x}'));
fail('InterpolationType','program strings fn f(x:String)->String{return "${x}"} return f("a")');
fail('Type','program strings return if true { "ok" } else { 1 }');
fail('Type','program strings return add("ok",1)');
fail('ConstantType','program strings const s:String="bad"; return 0');
const holes = n => 'program strings const x:Int=1; return "'+'${x}'.repeat(n)+'"';
assert.equal(run(holes(32)),'1'.repeat(32));
fail('StringHoles',holes(33));
const face = '\u{1f642}';
assert.equal(run(literal(face.repeat(1024))),face.repeat(1024));
fail('StringLimit',literal(face.repeat(1024)+'x'));
const dynamic = n => 'program strings const v:Int=-2147483648; return "'+'a'.repeat(n)+'${v}"';
assert.equal(run(dynamic(4085)).length,4096);
fail('StringLimit',dynamic(4086));
const repeated = n => 'program strings fn step(s:String,i:Int)->String{return "abcd"} return repeat('+n+',"",step)';
assert.equal(run(repeated(1024)),'abcd');
fail('StringLimit',repeated(1025));
assert.equal(run(repeated(1024)),'abcd');
assert.equal(run('program strings return if true { "ok" } else { "'+'x'.repeat(4096)+'" }'),'ok');
// Call, repeat and its two literals, body template, one hole and one byte.
const fuel = n => 'program strings fn id(a:Int,i:Int)->Int{return a} fn f(x:Int)->String{return "${x}"} return f(repeat('+n+',7,id))';
assert.equal(run(fuel(9993)),'7');
fail('Limit',fuel(9994));
for (const source of [read('report'),'program strings return 1']) {
  for (const target of [verify,s => replay(s,[]),emitPure])
    assert.throws(() => target(source),e => e.detail?.code === 'UnsupportedStrings');
  for (const target of [emitRust,compileWasm])
    assert.throws(() => target(source),e => e.detail?.code === 'Syntax');
}
const lib = n => 'module a strings fn use(s:String)->Int{return 1} export fn f()->Int{return use("' +
  'x'.repeat(n)+'")}';
const entry = 'program import a.f return add(f(),f())';
assert.equal(run(entry,undefined,[lib(2048)]),2);
assert.throws(() => run(entry,undefined,[lib(2049)]),e => e.detail?.code === 'StringLimit');
assert.throws(() => run(entry,undefined,['module a strings\nexport fn f()->Int{return 1}\nfn bad()->String{return "\\q"}']),
  e => e.detail?.code === 'StringEscape' && e.detail.module === 'a' && e.detail.line === 3);
console.log('String checks passed');
