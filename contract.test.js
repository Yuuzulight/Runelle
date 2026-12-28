'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { run } = require('./runelle/pure');
const { verify } = require('./runelle/verify');
const { replay } = require('./runelle/replay');

const example = fs.readFileSync('contract.runelle','utf8');
function check(source,status,reason) {
  const report = JSON.parse(JSON.stringify(verify(source)));
  assert.deepEqual(replay(source,report),[status]);
  if (reason) assert.equal(report[0].reason,reason);
  return report[0];
}
function scalar(clauses,body) {
  return 'program fn f(x:Int)->Int ' + clauses + ' {return ' + body + '} return 0';
}
const proof = check(example,'proved');
assert.equal(run(example),4);
assert.throws(() => replay(example,[{...proof,tree:'safe'}]));
assert.throws(() => replay(example,[{...proof,tree:[0,2147483647,'safe','excluded']}]));
assert.throws(() => replay(example,[{...proof,obligations:[]}]));
assert.throws(() => replay(example,[]));
check(scalar('requires lt(x,2147483647)','add(x,1)'),'proved');
check(scalar('requires lt(x,0) requires lt(0,x)','x'),'unknown','Inconsistent');
check(scalar('ensures eq(result,1)','if true { 1 } else { div(1,0) }'),'proved');
check(scalar('ensures eq(result,x)','x'),'unknown','Postcondition');
check(scalar('requires eq(div(1,0),0)','x'),'unknown','PossibleDivision');
check('program fn f(b:Bool)->Bool ensures result {return if b {b} else {not(b)}} return false','proved');
const bad = scalar('ensures true','add(x,1)');
const failure = check(bad,'refuted');
assert.deepEqual(failure.witness,{inputs:[2147483647],stage:'body',fault:'Overflow'});
for (const x of [0,2147483648]) assert.throws(() =>
  replay(bad,[{...failure,witness:{...failure.witness,inputs:[x]}}]));
assert.equal(check(scalar('ensures false','0'),'refuted').witness.stage,'ensures-0');
assert.equal(check(scalar('ensures true','div(x,-1)'),'refuted').witness.fault,'Overflow');
assert.equal(check(scalar('ensures eq(div(1,0),0)','x'),'refuted').witness.fault,'Division');
const step = 'program fn s(x:Int,i:Int)->Int{return x} fn f()->Int ensures true {return ';
check(step+'s(1,2)} return 0','unknown','Unsupported-call');
check(step+'repeat(9997,0,s)} return 0','unknown','Unsupported-repeat');
assert.equal(check(step+'repeat(9998,0,s)} return 0','refuted').witness.fault,'Limit');
assert.throws(() => verify(scalar('ensures 1','x')), /Type/);
assert.throws(() => verify(scalar('requires eq(result,1)','x')), /Unknown/);
assert.throws(() => verify('program return 1'), /NoContracts/);
assert.equal(run('program fn f(result:Int)->Int{return result} return f(9)'),9);
const many = Array.from({length:36},(_,i) => 'requires lt(x,' + i + ')').join(' ');
check(scalar(many,'x'),'proved');
const hints = Array.from({length:36},(_,i) => 'ensures not(lt(x,' + i + '))').join(' ');
check(scalar('requires not(lt(x,35)) ' + hints,'x'),'proved');
const redundant = Array.from({length:36},(_,i) =>
  'ensures if lt(x,' + i + ') { true } else { true }').join(' ');
check(scalar('ensures eq(result,x) ' + redundant,'x'),'unknown','ProofLimit');
console.log('Contract checks passed');
