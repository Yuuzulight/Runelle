'use strict';

const { parseAggregateBytesV1, snapshotInput, MAX_BYTES } = require('../runelle/pure');
const { detach } = require('../runelle/result');
const { Fault } = require('../runelle/check');

// A separate safe Rust diagnostic envelope, not a language array or C ABI.
const errors = Object.freeze(['Overflow','Division','Limit','Bounds','MissingInput','InputLimit']);
const scalar = t => t === 'Int' || t === 'Bool';
const invalidWire = () => new Error('Invalid Aggregate Bytes V1 result');

function compile(source, expectedType, allowEnums) {
  const { functions, root, data } = parseAggregateBytesV1(source);
  if (typeof expectedType !== 'string' || root.type !== expectedType || !data.has(root.type))
    throw new Fault('ResultType');
  const requireProfile = ok => { if (!ok) throw new Fault('UnsupportedAggregateBytesProfile'); };
  const requireIR = ok => { if (!ok) throw new Fault('InvalidAggregateBytesPlan'); };
  const types = [...data.entries()];
  requireProfile(types.length <= 8);
  const ids = new Map(types.map(([name],i) => [name,i]));
  const members = def => [...def.members.values()];
  for (const [name,def] of types) {
    requireIR(/^[A-Za-z_]\w*$/.test(name) && def.members instanceof Map &&
      [...def.members.entries()].every(([key,field],i) => /^[A-Za-z_]\w*$/.test(key) && field.index === i));
    requireProfile((def.kind === 'struct' || def.kind === 'enum') &&
      def.members.size >= 1 && def.members.size <= 8);
    if (def.kind === 'struct') requireProfile(members(def).every(field => scalar(field.type)));
    else requireProfile(members(def).every(field => field.type === undefined ||
      scalar(field.type) || (data.get(field.type)?.kind === 'struct' && ids.get(field.type) < ids.get(name))));
  }
  // Let the interpreter's detached-result validator check the schema before
  // input handling, just like runResult. The marker stops before evaluation or
  // any result-size traversal. This profile's flat schemas are a subset of it.
  const halt = Symbol();
  const options = allowEnums ? Object.freeze({ allowEnums:true }) : undefined;
  try { detach(data,root.type,() => { throw halt; },options); }
  catch (error) { if (error !== halt) throw error; }

  const valueType = t => scalar(t) || data.has(t);
  const paramType = t => valueType(t) || t === 'Bytes';
  const rustType = t => scalar(t) ? 'i32' : t === 'Bytes' ? '&Snapshot' : 'T' + ids.get(t);
  const fns = [...functions.values()];
  requireProfile(fns.every(f => !f.generic && f.types.every(paramType) &&
    valueType(f.body.type) && !f.requires.length && !f.ensures.length));
  requireIR(fns.every((f,i) => f.index === i && f.types.length <= 16));
  const heights = [];
  let budget = 32768;
  function validate(n, params, fnId, depth = 1) {
    requireIR(--budget >= 0 && depth <= 32 && n && typeof n === 'object');
    if (n.type === 'Bytes') requireProfile(n.kind === 'input' || n.kind === 'param');
    if (n.kind === 'const') {
      requireIR(scalar(n.type) && (n.type === 'Bool' ?
        (n.value === 0 || n.value === 1) : (n.value | 0) === n.value) && n.height === 1);
      return 1;
    }
    if (n.kind === 'param') {
      requireIR(paramType(n.type) && Number.isInteger(n.index) && n.index >= 0 &&
        params[n.index] === n.type && n.height === 1);
      return 1;
    }
    requireIR(Array.isArray(n.args) && n.args.length <= 16);
    if (n.kind === 'input') {
      requireIR(n.type === 'Bytes' && n.args.length === 0 && n.height === 1);
      return 1;
    }
    requireProfile(valueType(n.type));
    let expected, height = 0;
    switch (n.kind) {
      case 'length':
        requireIR(n.type === 'Int'); expected = ['Bytes']; break;
      case 'byte':
        requireIR(n.type === 'Int'); expected = ['Bytes','Int']; break;
      case 'construct': {
        const def = data.get(n.type);
        requireIR(def);
        if (def.kind === 'struct') {
          requireIR(n.tag === undefined);
          expected = members(def).map(f => f.type);
        } else {
          requireIR(Number.isInteger(n.tag) && n.tag >= 0 && n.tag < def.members.size);
          const variant = members(def)[n.tag];
          expected = variant.type === undefined ? [] : [variant.type];
        }
        break;
      }
      case 'field': {
        requireIR(n.args.length === 1);
        const def = data.get(n.args[0].type);
        requireIR(def?.kind === 'struct' && Number.isInteger(n.index) &&
          n.index >= 0 && n.index < def.members.size && members(def)[n.index].type === n.type);
        expected = [n.args[0].type]; break;
      }
      case 'call': case 'repeat': {
        const id = n.fn?.index;
        requireIR(Number.isInteger(id) && id >= 0 && id < fnId &&
          fns[id] === n.fn && n.fn.body.type === n.type);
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
      requireIR(arg.type === expected[i]);
      height = Math.max(height,validate(arg,params,fnId,depth+1));
    }
    requireIR(height < 64 && n.height === height+1);
    return height + 1;
  }
  for (const [id,f] of fns.entries()) heights.push(validate(f.body,f.types,id));
  validate(root,[],fns.length);

  function emit(n) {
    function value() {
      if (n.kind === 'const') return n.value + 'i32';
      if (n.kind === 'param') return '_p' + n.index;
      if (n.kind === 'input') return '_snapshot';
      const args = n.args.map(emit);
      const [a,b,c] = args;
      const lets = args.map((arg,i) => 'let a' + i + ' = ' + arg + '; ').join('');
      const refs = args.map((_,i) => 'a' + i);
      switch (n.kind) {
        case 'length': return lets + 'a0.len as i32';
        case 'byte': return lets + 'read_byte(a0,a1)?';
        case 'construct': {
          const type = rustType(n.type);
          return lets + (data.get(n.type).kind === 'struct' ?
            type + '(' + refs.join(',') + ')' :
            type + '::V' + n.tag + (refs.length ? '(' + refs.join(',') + ')' : ''));
        }
        case 'field': return lets + 'a0.' + n.index;
        case 'call': return lets + 'f' + n.fn.index + '(fuel,_snapshot' +
          refs.map(ref => ',' + ref).join('') + ')?';
        case 'if': return 'if (' + a + ') != 0 ' + b + ' else ' + c;
        case 'repeat': return 'let count = ' + a + '; let mut acc = ' + b +
          '; if !(0..=10000).contains(&count) { return Err(3) }' +
          ' for i in 0..count { acc = f' + n.fn.index + '(fuel,_snapshot,acc,i)?; } acc';
        case 'not': return '1 - ' + a;
        case 'lt': return lets + 'i32::from(a0 < a1)';
        case 'eq': return lets + 'i32::from(a0 == a1)';
        case 'div': return lets + 'if a1 == 0 { return Err(2) } a0.checked_div(a1).ok_or(1)?';
        case 'add': case 'sub': case 'mul':
          return lets + 'a0.checked_' + n.kind + '(a1).ok_or(1)?';
        default: throw new Fault('InvalidAggregateBytesPlan');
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
  for (const [name,def] of types) {
    const type = rustType(name);
    const fields = members(def);
    lines.push('#[derive(Clone,Copy)]');
    if (def.kind === 'struct') lines.push('struct ' + type + '(' + fields.map(f=>rustType(f.type)).join(',') + ');');
    else lines.push('enum ' + type + ' {' + fields.map((field,i) =>
      'V' + i + (field.type === undefined ? '' : '(' + rustType(field.type) + ')')).join(',') + '}');
  }
  for (const f of fns) {
    const params = f.types.map((t,i) => ',_p' + i + ':' + rustType(t)).join('');
    lines.push('fn f' + f.index + '(fuel:&mut u32,_snapshot:&Snapshot' + params +
      ')->Result<' + rustType(f.body.type) + ',i32>{ Ok(' + emit(f.body) + ') }');
  }
  // The safe function returns a fixed diagnostic array; user-defined source
  // fields are not serialized or represented by Rust's platform layout.
  const envelope = (tag, fields) => '[1,0,' + tag + ',' + fields.length + ',' +
    [...fields.map(f => 'i64::from(' + f + ')'),...Array(8-fields.length).fill('0')].join(',') + ']';
  const flatRefs = (def, v) => members(def).map((_,i) => v + '.' + i);
  const rootDef = data.get(root.type);
  let encode;
  if (rootDef.kind === 'struct') encode = envelope(-1,flatRefs(rootDef,'v'));
  else encode = 'match v {' + members(rootDef).map((variant,i) => {
    const prefix = rustType(root.type) + '::V' + i;
    if (variant.type === undefined) return prefix + ' => ' + envelope(i,[]);
    return prefix + '(value) => ' + envelope(i,scalar(variant.type) ? ['value'] :
      flatRefs(data.get(variant.type),'value'));
  }).join(',') + '}';
  lines.push('fn encode(v:' + rustType(root.type) + ')->[i64;12]{ ' + encode + ' }',
    'fn fault(e:i32)->[i64;12]{ [1,i64::from(e),-1,0,0,0,0,0,0,0,0,0] }',
    'fn run(fuel:&mut u32,_snapshot:&Snapshot)->Result<' + rustType(root.type) +
      ',i32>{ Ok(' + emit(root) + ') }',
    'pub fn execute_aggregate_bytes_v1(input:Option<&[u8]>)->[i64;12] {',
    'let input = match input { Some(v) => v, None => return fault(5) };',
    'if input.len() > ' + MAX_BYTES + ' { return fault(6) }',
    'let mut snapshot = Snapshot { data: [0u8;' + MAX_BYTES + '], len: input.len() };',
    'snapshot.data[..snapshot.len].copy_from_slice(input);',
    'match run(&mut 10000,&snapshot) { Ok(v) => encode(v), Err(e) => fault(e) }',
    '}');

  // The trusted source-derived schema is private to this closure, never
  // supplied by an external result or exposed as mutable Map metadata.
  function decode(raw) {
    if (!Array.isArray(raw) || Object.getPrototypeOf(raw) !== Array.prototype)
      throw invalidWire();
    const descriptors = Object.getOwnPropertyDescriptors(raw);
    if (Reflect.ownKeys(descriptors).length !== 13 || descriptors.length?.value !== 12)
      throw invalidWire();
    const values = Array.from({length:12},(_,i) => {
      const d = descriptors[String(i)];
      if (!d || !Object.hasOwn(d,'value') || typeof d.value !== 'bigint') throw invalidWire();
      return d.value;
    });
    const [version,status,tag,count,...payload] = values;
    if (version !== 1n) throw invalidWire();
    if (status !== 0n) {
      if (status < 1n || status > BigInt(errors.length) || tag !== -1n || count !== 0n ||
          payload.some(x=>x!==0n)) throw invalidWire();
      throw new Fault(errors[Number(status)-1]);
    }
    let fieldTypes, variant;
    if (rootDef.kind === 'struct') {
      if (tag !== -1n) throw invalidWire();
      fieldTypes = members(rootDef).map(f => f.type);
    } else {
      if (tag < 0n || tag >= BigInt(rootDef.members.size)) throw invalidWire();
      variant = members(rootDef)[Number(tag)];
      fieldTypes = variant.type === undefined ? [] :
        scalar(variant.type) ? [variant.type] : members(data.get(variant.type)).map(f => f.type);
    }
    if (count !== BigInt(fieldTypes.length) || payload.slice(fieldTypes.length).some(x=>x!==0n))
      throw invalidWire();
    const fields = fieldTypes.map((type,i) => {
      const v = payload[i];
      if (v < -2147483648n || v > 2147483647n || (type === 'Bool' && v !== 0n && v !== 1n))
        throw invalidWire();
      return Number(v);
    });
    const result = rootDef.kind === 'struct' ? {fields} : {
      tag:Number(tag), fields:variant.type === undefined ? [] :
        scalar(variant.type) ? fields : [{fields}]
    };
    return detach(data,root.type,() => result,options);
  }
  return Object.freeze({ rust:lines.join('\n'),resultType:root.type,decode });
}

function emitAggregateBytesV1(source,expectedType) { return compile(source,expectedType,false); }
function emitAggregateEnumBytesV1(source,expectedType) { return compile(source,expectedType,true); }
function prepare(source,input,expectedType,allowEnums) {
  const plan = compile(source,expectedType,allowEnums);
  return Object.freeze({ ...plan, bytes:Object.freeze(Array.from(snapshotInput(true,input))) });
}
function prepareAggregateBytesV1(source,input,expectedType) { return prepare(source,input,expectedType,false); }
function prepareAggregateEnumBytesV1(source,input,expectedType) { return prepare(source,input,expectedType,true); }

module.exports = { emitAggregateBytesV1, emitAggregateEnumBytesV1,
  prepareAggregateBytesV1, prepareAggregateEnumBytesV1 };
