'use strict';

// Trusted replay kernel. No search heuristics or user-supplied interval bounds.
const { parseScalar, evaluate } = require('./pure');
const { Fault } = require('./check');
const MIN = -2147483648, MAX = 2147483647;
const point = x => [x,x];
const domain = fn => fn.types.map(t => t === 'Bool' ? [0,1] : [MIN,MAX]);
const annotated = fn => fn.requires.length || fn.ensures.length;
const obligations = fn => ['consistent', 'requires-total', 'body-safe-within-fuel',
  ...fn.ensures.map((_,i) => 'ensures-' + i)];
function valid(test) { if (!test) throw new Error('InvalidCertificate'); }

function split(box, i, k) {
  valid(Number.isInteger(i) && i >= 0 && i < box.length && Number.isInteger(k));
  const [lo,hi] = box[i];
  valid(lo <= k && k < hi);
  const left = box.slice(), right = box.slice();
  left[i] = [lo,k]; right[i] = [k+1,hi];
  return [left,right];
}

// Each successful traversal visits a superset of all charged nodes on any
// concrete path. Calls and loops have no interval rule.
function range(root, box) {
  let fuel = 10000;
  function visit(n) {
    if (!fuel--) throw new Fault('ProofFuel');
    if (n.kind === 'const') return point(n.value);
    if (n.kind === 'param') return box[n.index];
    if (n.kind === 'call' || n.kind === 'repeat') throw new Fault('Unsupported-' + n.kind);
    const [a,b] = visit(n.args[0]);
    if (n.kind === 'not') return [1-b,1-a];
    if (n.kind === 'if') {
      if (a === b) return visit(n.args[a ? 1 : 2]);
      const yes = visit(n.args[1]), no = visit(n.args[2]);
      return [Math.min(yes[0],no[0]), Math.max(yes[1],no[1])];
    }
    const [c,d] = visit(n.args[1]);
    let bounds;
    switch (n.kind) {
      case 'lt': return [Number(b < c), Number(a < d)];
      case 'eq': return [Number(a === b && b === c && c === d), Number(a <= d && c <= b)];
      case 'add': bounds = [a+c,b+d]; break;
      case 'sub': bounds = [a-d,b-c]; break;
      case 'mul':
      case 'div': {
        if (n.kind === 'div' && c <= 0 && d >= 0) throw new Fault('PossibleDivision');
        const op = n.kind === 'mul' ? (x,y) => x*y : (x,y) => Math.trunc(x/y);
        const ends = [op(a,c),op(a,d),op(b,c),op(b,d)];
        bounds = [Math.min(...ends),Math.max(...ends)];
        break;
      }
      default: throw new Fault('Unsupported');
    }
    if (bounds[0] < MIN || bounds[1] > MAX) throw new Fault('PossibleOverflow');
    return bounds;
  }
  return visit(root);
}

function leaf(fn, box) {
  try {
    const assumptions = fn.requires.map(n => range(n,box));
    if (assumptions.some(r => !r[1])) return 'excluded';
    if (assumptions.some(r => !r[0])) return 'Mixed';
    const result = range(fn.body,box);
    for (const clause of fn.ensures)
      if (!range(clause,[...box,result])[0]) return 'Postcondition';
    return 'safe';
  } catch (e) {
    if (!(e instanceof Fault)) throw e;
    return e.detail.code;
  }
}

function witness(fn, inputs) {
  valid(Array.isArray(inputs) && inputs.length === fn.types.length);
  domain(fn).forEach(([lo,hi],i) =>
    valid(Number.isInteger(inputs[i]) && lo <= inputs[i] && inputs[i] <= hi));
  let stage = 'requires';
  try {
    if (!fn.requires.map(n => evaluate(n,inputs)).every(Boolean)) return null;
    stage = 'body';
    const value = evaluate(fn.body,inputs);
    for (const [i,n] of fn.ensures.entries()) {
      stage = 'ensures-' + i;
      if (!evaluate(n,[...inputs,value])) return { inputs, stage, value };
    }
    return null;
  } catch (e) {
    if (!(e instanceof Fault)) throw e;
    return stage === 'requires' ? null : { inputs, stage, fault: e.detail.code };
  }
}

function replayReport(source, evidence) {
  const entries = [...parseScalar(source).functions].filter(([,fn]) => annotated(fn));
  valid(entries.length && Array.isArray(evidence) && entries.length === evidence.length);
  let remaining = 511;
  return entries.map(([name,fn],i) => {
    const item = evidence[i];
    valid(item?.name === name && JSON.stringify(item.obligations) === JSON.stringify(obligations(fn)));
    const base = { name, obligations: obligations(fn),
      scope: 'annotated function only; no root or caller guarantee' };
    if (item.status === 'unknown') return { ...base, status: 'unknown' };
    if (item.status === 'refuted') {
      valid(Array.isArray(item.witness?.inputs));
      const actual = witness(fn,item.witness.inputs.slice());
      valid(actual && JSON.stringify(actual) === JSON.stringify(item.witness));
      return { ...base, status: 'refuted', witness: actual };
    }
    valid(item.status === 'proved');
    let inhabited = false;
    function check(tree,box,depth) {
      valid(remaining-- > 0 && depth <= 32);
      if (tree === 'safe' || tree === 'excluded') {
        valid(leaf(fn,box) === tree);
        if (tree === 'safe') inhabited = true;
        return tree;
      }
      valid(Array.isArray(tree) && tree.length === 4);
      const parts = split(box,tree[0],tree[1]);
      return [tree[0], tree[1], check(tree[2],parts[0],depth+1),
        check(tree[3],parts[1],depth+1)];
    }
    const tree = check(item.tree,domain(fn),0);
    valid(inhabited);
    return { ...base, status: 'proved', tree };
  });
}

function parseEvidence(text) {
  valid(typeof text === 'string');
  const clean = text.replace(/^\uFEFF/, '');
  const value = JSON.parse(clean);
  // Reject duplicate object keys (including Unicode-escaped equivalents).
  const stack = [];
  let i = 0;
  const readString = () => {
    const start = i++;
    while (i < clean.length) {
      const ch = clean[i++];
      if (ch === '\\') i++;
      else if (ch === '"') return JSON.parse(clean.slice(start, i));
    }
    throw new Error('InvalidCertificate');
  };
  while (i < clean.length) {
    const ch = clean[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') { i++; continue; }
    if (ch === '{') {
      i++;
      stack.push({ type: 'object', keys: new Set(), expectKey: true });
    } else if (ch === '}') {
      i++;
      stack.pop();
      const top = stack[stack.length - 1];
      if (top?.type === 'object') top.expectKey = false;
    } else if (ch === '[') {
      i++;
      stack.push({ type: 'array' });
    } else if (ch === ']') {
      i++;
      stack.pop();
      const top = stack[stack.length - 1];
      if (top?.type === 'object') top.expectKey = false;
    } else if (ch === ',') {
      i++;
      const top = stack[stack.length - 1];
      if (top?.type === 'object') top.expectKey = true;
    } else if (ch === ':') {
      i++;
      const top = stack[stack.length - 1];
      if (top?.type === 'object') top.expectKey = false;
    } else if (ch === '"') {
      const top = stack[stack.length - 1];
      if (top?.type === 'object' && top.expectKey) {
        const key = readString();
        valid(!top.keys.has(key));
        top.keys.add(key);
        top.expectKey = false;
      } else {
        readString();
      }
    } else {
      i++;
    }
  }
  return value;
}

function replayJson(source, text) {
  return replayReport(source, parseEvidence(text));
}

function replay(source, evidence) {
  return replayReport(source, evidence).map(item => item.status);
}

module.exports = { replayReport, replayJson, parseEvidence, annotated, obligations, domain, split, leaf, witness, replay };
