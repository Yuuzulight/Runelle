'use strict';

const { parseScalar, parseScalarConstants } = require('../runelle/pure');

// All names are numeric slots. Bool is represented internally by 0 or 1.
function emitProgram({ functions, root }) {
  function emit(n) {
    function value() {
      if (n.kind === 'const') return n.value + 'i32';
      if (n.kind === 'param') return '_p' + n.index;
      const args = n.args.map(emit);
      const [a,b,c] = args;
      switch (n.kind) {
        case 'call': return args.map((arg,i) => 'let a' + i + ' = ' + arg + '; ').join('') +
          'f' + n.fn.index + '(fuel,' + args.map((_,i) => 'a' + i).join(',') + ')?';
        case 'if': return 'if (' + a + ') != 0 ' + b + ' else ' + c;
        case 'repeat': return 'let count = ' + a + '; let mut acc = ' + b +
          '; if !(0..=10000).contains(&count) { return Err(3) }' +
          ' for i in 0..count { acc = f' + n.fn.index + '(fuel,acc,i)?; } acc';
        case 'lt': return 'i32::from((' + a + ') < (' + b + '))';
        case 'eq': return 'i32::from((' + a + ') == (' + b + '))';
        case 'not': return '1 - ' + a;
        case 'div': return 'let x = ' + a + '; let y = ' + b +
          '; if y == 0 { return Err(2) } x.checked_div(y).ok_or(1)?';
        default: return '(' + a + ').checked_' + n.kind + '(' + b + ').ok_or(1)?';
      }
    }
    return '{ *fuel = fuel.checked_sub(1).ok_or(3)?; ' + value() + ' }';
  }
  const lines = ['#![allow(dead_code)]'];
  for (const fn of functions.values()) {
    const params = fn.types.map((_,i) => '_p' + i + ':i32');
    lines.push('fn f' + fn.index + '(fuel:&mut u32,' + params.join(',') +
      ')->Result<i32,i32>{ Ok(' + emit(fn.body) + ') }');
  }
  lines.push('fn run(fuel:&mut u32)->Result<i32,i32>{ Ok(' + emit(root) + ') }',
    '#[no_mangle] pub extern "C" fn execute()->i64 { match run(&mut 10000) {',
    'Ok(v) => v as i64, Err(e) => 2147483647i64 + e as i64 } }',
    '#[cfg(not(target_arch="wasm32"))] fn main(){ println!("{}",execute()); }');
  return { rust: lines.join('\n'), rootType: root.type };
}

// Parse once, retaining the checked root type for application builds.
function emitPureWithType(source) { return emitProgram(parseScalar(source)); }
function emitPure(source) { return emitPureWithType(source).rust; }
function emitPureConstants(source) { return emitProgram(parseScalarConstants(source)).rust; }
function emitPureModules(source, sources) {
  return emitProgram(require('./scalar').checkedModules(source,sources).program).rust;
}
module.exports = { emitPure, emitPureWithType, emitPureConstants, emitPureModules };
