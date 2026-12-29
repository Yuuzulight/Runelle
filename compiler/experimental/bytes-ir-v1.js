'use strict';

// Versioned, bounded typed input-read IR proof. No general native ABI or code emitter.
const { parseScalarBytesV1, snapshotInput } = require('../../runelle/pure');
const { Fault } = require('../../runelle/check');
const scalar = t => t === 'Int' || t === 'Bool';
const maxWire = 2 ** 22;
const fail = () => { throw new Fault('InvalidBytesIR'); };
const need = b => { if (!b) fail(); };
const natural = (v,n) => Number.isInteger(v) && v >= 0 && v < n;
const int32 = n => Number.isInteger(n) && n >= -2147483648 && n <= 2147483647;

function decode(wire) {
  need(typeof wire === 'string' && wire.length <= maxWire);
  let ir;
  try { ir = JSON.parse(wire); } catch { fail(); }
  // Canonical JSON arrays only; rejects alternative numbers, whitespace,
  // sparse/nonnumeric fields and trailing content without reading accessors.
  need(Array.isArray(ir) && ir.length === 2 && ir[0] === 1 && Array.isArray(ir[1]));
  const fs = ir[1];
  need(fs.length > 0 && fs.length <= 32768);
  const heights = [];
  let budget = 32768;
  for (const [id,f] of fs.entries()) {
    need(Array.isArray(f) && f.length === 3);
    const [params,t,body] = f;
    need(Array.isArray(params) && params.length <= 16 && params.every(scalar) &&
      scalar(t) && (id < fs.length - 1 || !params.length));
    function check(node, depth, inputOperand = false) {
      need(--budget >= 0 && depth <= 32 && Array.isArray(node) && node.length === 4);
      const [op,type,k,args] = node;
      need(Array.isArray(args) && args.length <= 16);
      if (inputOperand) {
        need(op === 'input' && type === 'Bytes' && k === null && args.length === 0);
        return 1;
      }
      need(scalar(type));
      let expected = [], h = 0;
      if (!['const','param','call','repeat'].includes(op)) need(k === null);
      switch (op) {
        case 'const': need(type === 'Bool' ? natural(k,2) : int32(k)); break;
        case 'param': need(natural(k,params.length) && params[k] === type); break;
        case 'length': need(type === 'Int'); expected = ['Bytes']; break;
        case 'byte': need(type === 'Int'); expected = ['Bytes','Int']; break;
        case 'call': case 'repeat':
          need(natural(k,id) && fs[k][1] === type);
          h = heights[k];
          if (op === 'repeat') {
            need(fs[k][0].length === 2 && fs[k][0][0] === type && fs[k][0][1] === 'Int');
            expected = ['Int',type];
          } else expected = fs[k][0];
          break;
        case 'if': expected = ['Bool',type,type]; break;
        case 'not': need(type === 'Bool'); expected = ['Bool']; break;
        case 'add': case 'sub': case 'mul': case 'div': case 'lt': case 'eq':
          need(type === (['lt','eq'].includes(op) ? 'Bool' : 'Int'));
          expected = ['Int','Int']; break;
        default: fail();
      }
      need(args.length === expected.length);
      for (let i=0;i<args.length;i++) {
        h = Math.max(h,check(args[i],depth+1,expected[i] === 'Bytes'));
        need(args[i][1] === expected[i]);
      }
      need(h < 64);
      return h+1;
    }
    heights.push(check(body,1));
    need(body[1] === t);
  }
  need(JSON.stringify(ir) === wire);
  return fs;
}
function verify(wire) { decode(wire); }
function lower(source) {
  if (typeof source !== 'string' || Buffer.byteLength(source) > 65536)
    throw new Fault('UnsupportedBytesProfile');
  const { functions, root } = parseScalarBytesV1(source);
  const fns = [...functions.values()];
  if (fns.some((f,i) => f.index !== i || f.generic || f.requires.length || f.ensures.length))
    throw new Fault('UnsupportedBytesProfile');
  function tree(n) {
    return [n.kind,n.type,n.fn?.index ?? n.index ?? n.value ?? null,(n.args || []).map(tree)];
  }
  const wire = JSON.stringify([1,[...fns,{types:[],body:root}]
    .map(f=>[f.types,f.body.type,tree(f.body)])]);
  verify(wire);
  return wire;
}

// Model, not native execution. The independent verifier is the boundary.
function model(wire, input) {
  const fs = decode(wire);
  const snapshot = snapshotInput(true,input);
  let fuel = 10000, byteReads = 0;
  const checked = n => {
    if (n < -2147483648n || n > 2147483647n) throw new Fault('Overflow');
    return Number(n);
  };
  function visit([op,,k,args],env) {
    if (!fuel) throw new Fault('Limit');
    fuel--;
    const at = i => visit(args[i],env);
    if (op === 'const') return k;
    if (op === 'param') return env[k];
    if (op === 'input') return snapshot;
    if (op === 'if') return at(0) ? at(1) : at(2);
    const values = args.map((_,i)=>at(i));
    const [a,b] = values;
    switch(op) {
      case 'length': return a.length;
      case 'byte':
        if (b < 0 || b >= a.length) throw new Fault('Bounds');
        byteReads++;
        return a[b];
      case 'call': return visit(fs[k][2],values);
      case 'repeat': {
        if (a < 0 || a > 10000) throw new Fault('Limit');
        let v = b;
        for (let i=0;i<a;i++) v = visit(fs[k][2],[v,i]);
        return v;
      }
      case 'not': return 1-a;
      case 'eq': return Number(a===b);
      case 'lt': return Number(a<b);
      case 'add': return checked(BigInt(a)+BigInt(b));
      case 'sub': return checked(BigInt(a)-BigInt(b));
      case 'mul': return checked(BigInt(a)*BigInt(b));
      case 'div':
        if (!b) throw new Fault('Division');
        return checked(BigInt(a)/BigInt(b));
      default: fail();
    }
  }
  const root = fs.at(-1);
  const value = visit(root[2],[]);
  return {value: root[1] === 'Bool' ? Boolean(value) : value, fuel:10000-fuel, byteReads};
}
function runModel(source,input) { return model(lower(source),input); }
module.exports = { lower, verify, model, runModel };
