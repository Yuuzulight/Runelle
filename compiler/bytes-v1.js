'use strict';

const { parseScalarBytesV1, snapshotInput, MAX_BYTES } = require('../runelle/pure');
const { Fault } = require('../runelle/check');

// New, separate Rust-only scalar profile. These are not the existing
// execute() export/error namespace, COFF IR, or a pointer/caller ABI.
const errors = Object.freeze(['Overflow','Division','Limit','Bounds','MissingInput','InputLimit']);
const firstFault = 2147483648n;
const scalar = t => t === 'Int' || t === 'Bool';

function compile(source) {
  const { functions, root } = parseScalarBytesV1(source);
  const fns = [...functions.values()];
  const requireProfile = ok => { if (!ok) throw new Fault('UnsupportedBytesProfile'); };
  const requireIR = ok => { if (!ok) throw new Fault('InvalidBytesPlan'); };
  requireProfile(scalar(root.type) && fns.every(f => !f.generic && f.types.every(scalar) &&
    scalar(f.body.type) && !f.requires.length && !f.ensures.length));
  requireIR(fns.every((f,i) => f.index === i && f.types.length <= 16));
  let budget = 32768;
  const heights = [];
  function validate(n, params, fnId, depth = 1, allowInput = false) {
    requireIR(--budget >= 0 && depth <= 32 && n && typeof n === 'object');
    if (n.kind === 'const') {
      requireIR(scalar(n.type) && (n.type === 'Bool' ?
        (n.value === 0 || n.value === 1) : (n.value | 0) === n.value) && n.height === 1);
      return 1;
    }
    if (n.kind === 'param') {
      requireIR(scalar(n.type) && Number.isInteger(n.index) &&
        n.index >= 0 && params[n.index] === n.type && n.height === 1);
      return 1;
    }
    requireIR(Array.isArray(n.args) && n.args.length <= 16);
    if (n.kind === 'input') {
      requireProfile(allowInput);
      requireIR(n.type === 'Bytes' && n.args.length === 0 && n.height === 1);
      return 1;
    }
    requireProfile(scalar(n.type));
    let expected, height = 0;
    switch (n.kind) {
      case 'length':
        requireIR(n.type === 'Int'); expected = ['Bytes']; break;
      case 'byte':
        requireIR(n.type === 'Int'); expected = ['Bytes','Int']; break;
      case 'call':
      case 'repeat': {
        const id = n.fn?.index;
        requireIR(Number.isInteger(id) && id >= 0 && id < fnId && fns[id] === n.fn &&
          n.fn.body.type === n.type);
        height = heights[id];
        if (n.kind === 'call') expected = n.fn.types;
        else {
          requireIR(n.fn.types.length === 2 && n.fn.types[0] === n.type && n.fn.types[1] === 'Int');
          expected = ['Int',n.type];
        }
        break;
      }
      case 'if': expected = ['Bool',n.type,n.type]; break;
      case 'not': requireIR(n.type === 'Bool'); expected = ['Bool']; break;
      case 'add': case 'sub': case 'mul': case 'div': case 'lt': case 'eq':
        requireIR(n.type === (['lt','eq'].includes(n.kind) ? 'Bool' : 'Int'));
        expected = ['Int','Int']; break;
      default: requireProfile(false);
    }
    requireIR(n.args.length === expected.length);
    for (const [i,arg] of n.args.entries()) {
      const isInputOperand = expected[i] === 'Bytes';
      if (isInputOperand) requireProfile(arg.kind === 'input');
      requireIR(arg.type === expected[i]);
      height = Math.max(height, validate(arg,params,fnId,depth+1,isInputOperand));
    }
    requireIR(height < 64 && n.height === height + 1);
    return height + 1;
  }
  for (const [id,f] of fns.entries()) heights.push(validate(f.body,f.types,id));
  validate(root,[],fns.length);

  // Input nodes are fused into their read operation only after the shape/type
  // validation above. Still charge one additional visit for that child, before
  // evaluating the byte index. No value of type Bytes can escape this profile.
  function emit(n) {
    function value() {
      if (n.kind === 'const') return n.value + 'i32';
      if (n.kind === 'param') return '_p' + n.index;
      if (n.kind === 'length') return 'tick(fuel)?; _snapshot.len as i32';
      if (n.kind === 'byte') return 'tick(fuel)?; let index = ' + emit(n.args[1]) +
        '; read_byte(_snapshot,index)?';
      const args = n.args.map(emit);
      const [a,b,c] = args;
      switch (n.kind) {
        case 'call': return args.map((arg,i) => 'let a' + i + ' = ' + arg + '; ').join('') +
          'f' + n.fn.index + '(fuel,_snapshot' + args.map((_,i) => ',a' + i).join('') + ')?';
        case 'if': return 'if (' + a + ') != 0 ' + b + ' else ' + c;
        case 'repeat': return 'let count = ' + a + '; let mut acc = ' + b +
          '; if !(0..=10000).contains(&count) { return Err(3) }' +
          ' for i in 0..count { acc = f' + n.fn.index + '(fuel,_snapshot,acc,i)?; } acc';
        case 'not': return '1 - ' + a;
        case 'lt': return 'let x = ' + a + '; let y = ' + b + '; i32::from(x < y)';
        case 'eq': return 'let x = ' + a + '; let y = ' + b + '; i32::from(x == y)';
        case 'div': return 'let x = ' + a + '; let y = ' + b +
          '; if y == 0 { return Err(2) } x.checked_div(y).ok_or(1)?';
        case 'add': case 'sub': case 'mul':
          return 'let x = ' + a + '; let y = ' + b + '; x.checked_' + n.kind + '(y).ok_or(1)?';
        default: throw new Fault('InvalidBytesPlan');
      }
    }
    return '{ tick(fuel)?; ' + value() + ' }';
  }

  const lines = ['#![allow(dead_code)]',
    'struct Snapshot { data: [u8;' + MAX_BYTES + '], len: usize }',
    'fn tick(fuel:&mut u32)->Result<(),i32>{ *fuel = fuel.checked_sub(1).ok_or(3)?; Ok(()) }',
    'fn read_byte(snapshot:&Snapshot,index:i32)->Result<i32,i32>{',
    'if index < 0 || (index as usize) >= snapshot.len { return Err(4) }',
    'snapshot.data.get(index as usize).copied().map(i32::from).ok_or(4) }'];
  for (const fn of fns) {
    const params = fn.types.map((_,i) => ',_p' + i + ':i32').join('');
    lines.push('fn f' + fn.index + '(fuel:&mut u32,_snapshot:&Snapshot' + params +
      ')->Result<i32,i32>{ Ok(' + emit(fn.body) + ') }');
  }
  lines.push('fn run(fuel:&mut u32,_snapshot:&Snapshot)->Result<i32,i32>{ Ok(' + emit(root) + ') }',
    'fn result(code:i32)->i64 { 2147483647i64 + i64::from(code) }',
    'pub fn execute_bytes_v1(input:Option<&[u8]>)->i64 {',
    'let input = match input { Some(v) => v, None => return result(5) };',
    'if input.len() > ' + MAX_BYTES + ' { return result(6) }',
    'let mut snapshot = Snapshot { data: [0u8;' + MAX_BYTES + '], len: input.len() };',
    'snapshot.data[..snapshot.len].copy_from_slice(input);',
    'match run(&mut 10000,&snapshot) { Ok(v) => i64::from(v), Err(e) => result(e) }',
    '}');
  return Object.freeze({ rust: lines.join('\n'), resultType: root.type });
}

// A host prepares exactly the same bounded input snapshot as the interpreter.
// The frozen array is private copied storage, not a live view of its input.
// Rust makes its own fixed-size copy when the safe function is invoked.
function prepareBytesScalarV1(source, input) {
  const plan = compile(source); // source diagnostics precede input diagnostics
  const bytes = Object.freeze(Array.from(snapshotInput(true,input)));
  return Object.freeze({ ...plan, bytes });
}

function decodeBytesScalarV1(raw, resultType) {
  if (typeof raw !== 'bigint' || !scalar(resultType)) throw new Error('Invalid Bytes V1 result');
  if (raw >= firstFault && raw < firstFault + BigInt(errors.length))
    throw new Fault(errors[Number(raw-firstFault)]);
  if (raw < -2147483648n || raw > 2147483647n ||
      (resultType === 'Bool' && raw !== 0n && raw !== 1n))
    throw new Error('Invalid Bytes V1 result');
  return resultType === 'Bool' ? raw === 1n : Number(raw);
}

module.exports = { emitPureBytesV1: compile, prepareBytesScalarV1, decodeBytesScalarV1 };
