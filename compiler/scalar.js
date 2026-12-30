'use strict';

const { parseScalar, parseScalarConstants, parseScalarModules } = require('../runelle/pure');

function lowerProgram({ functions, root }) {
  function tree(n) {
    return [n.kind, n.type, n.fn?.index ?? n.index ?? n.value ?? null,
      (n.args || []).map(tree)];
  }
  return [...functions.values(), { types: [], body: root }]
    .map(f => [f.types, f.body.type, tree(f.body)]);
}

function verify(ir) {
  function requireIR(ok) { if (!ok) throw new Error('Invalid scalar IR'); }
  const scalar = t => t === 'Int' || t === 'Bool';
  const index = (i,n) => Number.isInteger(i) && i >= 0 && i < n;
  requireIR(Array.isArray(ir) && ir.length > 0 && ir.length <= 32768);
  const heights = [];
  let budget = 32768;
  for (const [id,f] of ir.entries()) {
    requireIR(Array.isArray(f) && f.length === 3);
    const [params,result,body] = f;
    requireIR(Array.isArray(params) && params.length <= 16 && [...params].every(scalar)
      && scalar(result) && (id < ir.length - 1 || !params.length));
    function check(node, depth) {
      requireIR(--budget >= 0 && depth <= 32 && Array.isArray(node) && node.length === 4);
      const [op,t,k,args] = node;
      requireIR(scalar(t) && Array.isArray(args) && args.length <= 16);
      let expected = [], height = 0;
      if (!['const','param','call','repeat'].includes(op)) requireIR(k === null);
      switch (op) {
        case 'const': requireIR(t === 'Bool' ? index(k,2) : (k|0) === k); break;
        case 'param': requireIR(index(k,params.length) && params[k] === t); break;
        case 'repeat':
        case 'call': {
          requireIR(index(k,id) && ir[k][1] === t);
          height = heights[k];
          const types = ir[k][0];
          if (op === 'repeat') {
            requireIR(types.length === 2 && types[0] === t && types[1] === 'Int');
            expected = ['Int',t];
          } else expected = types;
          break;
        }
        case 'if': expected = ['Bool',t,t]; break;
        case 'not': requireIR(t === 'Bool'); expected = ['Bool']; break;
        case 'add': case 'sub': case 'mul': case 'div': case 'lt': case 'eq':
          requireIR(t === (['lt','eq'].includes(op) ? 'Bool' : 'Int'));
          expected = ['Int','Int']; break;
        default: requireIR(false);
      }
      requireIR(args.length === expected.length);
      for (const [i,arg] of args.entries()) {
        height = Math.max(height, check(arg,depth+1));
        requireIR(arg[1] === expected[i]);
      }
      requireIR(height < 64);
      return height + 1;
    }
    heights.push(check(body,1));
    requireIR(body[1] === result);
  }
}

function lower(source) { return lowerProgram(parseScalar(source)); }
function lowerConstants(source) { return lowerProgram(parseScalarConstants(source)); }
function checkedModules(source, sources) {
  const program = parseScalarModules(source,sources);
  const ir = lowerProgram(program);
  verify(ir);
  return { program, ir };
}
function lowerModules(source, sources) { return checkedModules(source,sources).ir; }
function verifyBytes(ir) {
  function requireIR(ok) { if (!ok) throw new Error('Invalid scalar bytes IR'); }
  const scalar = t => t === 'Int' || t === 'Bool';
  const index = (i,n) => Number.isInteger(i) && i >= 0 && i < n;
  requireIR(Array.isArray(ir) && ir.length > 0 && ir.length <= 32768);
  const heights = [];
  let budget = 32768;
  for (const [id,f] of ir.entries()) {
    requireIR(Array.isArray(f) && f.length === 3);
    const [params,result,body] = f;
    requireIR(Array.isArray(params) && params.length <= 16 && [...params].every(scalar)
      && scalar(result) && (id < ir.length - 1 || !params.length));
    function check(node, depth, inputOperand = false) {
      requireIR(--budget >= 0 && depth <= 32 && Array.isArray(node) && node.length === 4);
      const [op,t,k,args] = node;
      requireIR(Array.isArray(args) && args.length <= 16);
      if (inputOperand) {
        requireIR(op === 'input' && t === 'Bytes' && k === null && args.length === 0);
        return 1;
      }
      requireIR(scalar(t));
      let expected = [], height = 0;
      if (!['const','param','call','repeat'].includes(op)) requireIR(k === null);
      switch (op) {
        case 'const': requireIR(t === 'Bool' ? index(k,2) : (k|0) === k); break;
        case 'param': requireIR(index(k,params.length) && params[k] === t); break;
        case 'length': requireIR(t === 'Int'); expected = ['Bytes']; break;
        case 'byte': requireIR(t === 'Int'); expected = ['Bytes','Int']; break;
        case 'repeat':
        case 'call': {
          requireIR(index(k,id) && ir[k][1] === t);
          height = heights[k];
          const types = ir[k][0];
          if (op === 'repeat') {
            requireIR(types.length === 2 && types[0] === t && types[1] === 'Int');
            expected = ['Int',t];
          } else expected = types;
          break;
        }
        case 'if': expected = ['Bool',t,t]; break;
        case 'not': requireIR(t === 'Bool'); expected = ['Bool']; break;
        case 'add': case 'sub': case 'mul': case 'div': case 'lt': case 'eq':
          requireIR(t === (['lt','eq'].includes(op) ? 'Bool' : 'Int'));
          expected = ['Int','Int']; break;
        default: requireIR(false);
      }
      requireIR(args.length === expected.length);
      for (const [i,arg] of args.entries()) {
        height = Math.max(height, check(arg,depth+1,expected[i] === 'Bytes'));
        requireIR(arg[1] === expected[i]);
      }
      requireIR(height < 64);
      return height + 1;
    }
    heights.push(check(body,1));
    requireIR(body[1] === result);
  }
}

function lowerModulesBytes(source, sources) {
  const { parseScalarModulesBytes } = require('./experimental/module-bytes/bytes-linker');
  const ir = lowerProgram(parseScalarModulesBytes(source, sources));
  verifyBytes(ir);
  return ir;
}
module.exports = { lowerModulesBytes, lower, lowerConstants, lowerModules, checkedModules, verify, verifyBytes };
