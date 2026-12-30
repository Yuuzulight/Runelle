'use strict';
// Source templates and an independent cost calculation. No Runelle imports.
const assert = require('node:assert/strict');
const seeds = [0x51ca1a7, 0x1cedc0e0, 0x82bbd113, 0xc0ffee42];
function generate(seed) {
  let state = seed;
  function pick(n) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state >>> 8) % n;
  }
  const count = 3 + pick(6), pivot = 1 + pick(count - 1);
  const start = -2 - pick(91), unit = 1 + pick(7);
  const rows = [];
  function pair(name, body, want, refuse, unsupported) {
    const classic = 'program\n' + body;
    const themed = 'system\r\n' + body.replaceAll('fn ', 'art ').replaceAll('const ', 'rune ')
      .replaceAll('let ', 'bind ').replaceAll('\n', '\r\n');
    rows.push({seed, name, classic, themed, want, refuse, unsupported});
  }

  // The guard burns N+6 visits before the selected arm. Test both sides
  // of the final entry, even when that entry determines an arithmetic fault.
  function boundary(name, declarations, expr, result, cost, bool = false) {
    pair(name, declarations + 'return ' + expr, result);
    for (const missing of [0, 1]) {
      const n = 10000 - cost - 6 + missing;
      assert(n >= 0 && n <= 10000);
      pair(name + (missing ? '-short' : '-exact'),
        'fn keep(x:Int,j:Int)->Int{return x}\n' + declarations +
        'return if eq(repeat(' + n + ',0,keep),0) { ' + expr + ' } else { ' +
        (bool ? 'false' : '0') + ' }', missing ? 'Limit' : result);
    }
  }

  const computed = Boolean(seed & 1);
  const countSource = computed ? 'sub(' + (count+unit) + ',' + unit + ')' : String(count);
  const fold = 'repeat(' + countSource + ',' + start + ',step)';
  // Per iteration: if+eq+index+pivot, then add+acc+unit or the chosen
  // expression. At the pivot x=start+pivot*unit. Use BigInt truncation.
  const x = BigInt(start + pivot * unit);
  const choices = [
    ['quotient', 'div(x,-' + unit + ')', Number(x / -BigInt(unit)) + (count-pivot-1)*unit, 3],
    ['product', 'mul(2147483647,sub(i,' + (pivot-2) + '))', 'Overflow', 5],
    ['zero', 'div(x,sub(i,' + pivot + '))', 'Division', 5],
  ];
  for (const [name, selected, want, visits] of choices) {
    const steps = typeof want === 'string' ? pivot + 1 : count;
    boundary(name, 'fn step(x:Int,i:Int)->Int{return if eq(i,' + pivot + ') { ' +
      selected + ' } else { add(x,' + unit + ') }}\n', fold, want, (computed ? 5 : 3) + 7*(steps-1) + 4 + visits);
  }

  // Rebind the same two parameter names in opposite order across a call.
  // Each iteration costs 3 for the step call and arguments, 4 for the
  // condition and 1 for the read. Only early iterations enter the not chain.
  const initial = Boolean(seed & 2), depth = 1 + ((seed >>> 4) & 3);
  const flip = 'not('.repeat(depth) + 'x' + ')'.repeat(depth);
  const toggled = initial !== Boolean((pivot*depth)%2);
  boundary('toggle',
    'fn flip(i:Int,x:Bool)->Bool{return if lt(i,' + pivot + ') { ' + flip + ' } else { x }}\n' +
    'fn step(x:Bool,i:Int)->Bool{return flip(i,x)}\n',
    'repeat(' + count + ',' + initial + ',step)', toggled,
    3 + 8*count + depth*pivot, true);

  // The condition selects a valid negative argument. Both subsequent
  // arguments are strict even though the callee ignores them.
  const left = 'div(' + start + ',0)', right = 'sub(-2147483648,' + unit + ')';
  for (const reverse of [false,true]) {
    const args = reverse ? [right,left] : [left,right];
    boundary(reverse ? 'sub-first' : 'div-first',
      'fn take(x:Int,y:Int,z:Int)->Int{return x}\n',
      'take(if lt(' + start + ',0) { ' + start + ' } else { ' + args[1] + ' },' + args + ')',
      reverse ? 'Overflow' : 'Division', 1 + 5 + 3);
  }
  pair('opposite', 'fn invert(x:Bool)->Bool{return not(x)}\nreturn invert(' +
    (toggled ? 'lt(' + start + ',0)' : 'lt(0,' + start + ')') + ')', !toggled);
  pair('seed-before-range', 'fn step(x:Int,i:Int)->Int{return x}\nreturn repeat(' +
    (10001+count) + ',' + left + ',step)', 'Division');
  pair('range', 'fn step(x:Int,i:Int)->Int{return x}\nreturn repeat(' + start + ',0,step)', 'Limit');
  pair('constant', 'const bias:Int=add(' + start + ',' + unit + ');\n' +
    'fn shift(x:Int)->Int{return sub(x,bias)}\nreturn shift(' + start + ')',
    -unit, undefined, 'UnsupportedConstants');
  const bad = (name,body,code) => pair(name,body,undefined,code);
  bad('unused-arm','return if true { ' + start + ' } else { not(false) }','Type');
  bad('unknown-arm','return if false { missing(' + start + ') } else { 0 }','Unknown');
  bad('wrong-index','fn step(x:Int,i:Bool)->Int{return x}\nreturn repeat(0,' + start + ',step)','Type');
  bad('local-job-binding','fn f(x:Int)->Int{let y=x return y}\nreturn f(' + start + ')','Syntax');
  bad('duplicate','fn f(x:Int,x:Bool)->Int{return ' + start + '}\nreturn f(0,true)','Duplicate');
  bad('range-literal','return ' + (2147483648 - start),'Range');
  return rows;
}
module.exports = {generate,seeds};
