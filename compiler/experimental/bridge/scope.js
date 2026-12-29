'use strict';

// Independent oracle for fixed, bounded bootstrap sources. Its only
// products are comparison data and a bounded model. No host operations.
const assert = require('node:assert/strict');
const { tokenizePure } = require('../../../runelle/strings');
const ops = new Map([['add',1],['sub',2],['mul',3]]);

function inspect(source,version4=false) {
  const words = tokenizePure(source).tokens.map(t => t.word);
  const names = new Map(), frames = [], data = [];
  let i = 0, nodes = 0, loop = false, statements = false;
  function take(word) { assert.equal(words[i++],word); }
  function name() {
    const w = words[i++];
    assert(/^[a-z]{1,6}$/.test(w ?? '') && !ops.has(w));
    assert(!['if','else','return','while','repeat','true','false','lt','eq','div','not'].includes(w));
    return w;
  }
  function expr(params=[],locals=[],depth=1) {
    assert(++nodes <= 63 && depth <= 16);
    const token = words[i++];
    if (token === '-' || /^\d+$/.test(token)) {
      if (token === '-') assert(/^\d+$/.test(words[i]));
      const value = token === '-' ? -Number(words[i++]) : Number(token);
      const bytes = Buffer.alloc(4);
      bytes.writeInt32LE(value);
      data.push(0,...bytes);
      return {tag:0,value};
    }
    if (words[i] !== '(') {
      const tag = locals.includes(token) ? 9 : 5;
      const value = (tag === 9 ? locals : params).indexOf(token);
      assert(value >= 0);
      data.push(tag,value);
      return {tag,value};
    }
    take('(');
    if (token === 'repeat') {
      assert(version4 && !loop);
      loop = true;
      data.push(10);
      const count = expr(params,locals,depth+1);
      take(',');
      const seed = expr(params,locals,depth+1);
      take(',');
      const value = names.get(name());
      assert(Number.isInteger(value) && frames[value].params.length === 2);
      take(')');
      data.push(value);
      return {tag:10,value,args:[count,seed]};
    }
    const tag = ops.get(token) ?? 4, value = names.get(token);
    data.push(tag);
    if (tag === 4) {
      assert(Number.isInteger(value));
      data.push(value);
    }
    const args = [];
    const arity = tag === 4 ? frames[value].params.length : 2;
    for (let j=0; j<arity; j++) {
      if (j) take(',');
      args.push(expr(params,locals,depth+1));
    }
    take(')');
    return {tag,value,args};
  }
  take('system');
  while (words[i] === 'art') {
    take('art');
    const id = name(), params = [], locals = [], inits = [];
    assert(!names.has(id) && frames.length < 16);
    assert(!['main','get','put','read','write','abort','band','shr'].includes(id));
    take('(');
    if (words[i] !== ')') {
      for (let n=0; n<2; n++) {
        if (n) take(',');
        const p = name();
        assert(!params.includes(p));
        params.push(p);
        take(':'); take('Int');
      }
    }
    take(')'); take('->'); take('Int'); take('{');
    const count = data.push(0)-1;
    function guard(depth) {
      assert(depth <= 2);
      take('if');
      statements = true;
      const tag = words[i++] === 'lt' ? 11 : 12;
      assert(tag === 11 || words[i-1] === 'eq');
      // Reserve one extra code unit for the join and one per arm.
      nodes += 4;
      data.push(tag);
      take('(');
      const left = expr(params,locals,depth+1);
      take(',');
      const right = expr(params,locals,depth+1);
      take(')');
      function arm() {
        take('{');
        if (words[i] === 'if') {
          data.push(254);
          const nested = guard(depth+1);
          take('}');
          return [nested];
        }
        const calls = [];
        while (words[i] !== '}') {
          assert(calls.length < 3);
          const value = names.get(name());
          assert(Number.isInteger(value) && !frames[value].params.length);
          take('('); take(')');
          calls.push({tag:4,value,args:[]});
        }
        take('}');
        if (!calls.length) data.push(255);
        else {
          nodes += calls.length-1;
          calls.forEach(({value},j) => data.push(value + (j+1 < calls.length ? 16 : 0)));
        }
        return calls;
      }
      const yes = arm();
      take('else');
      const no = arm();
      return {tag,args:[left,right],yes,no,discard:true};
    }
    while (words[i] !== 'return') {
      assert(inits.length < 8);
      if (words[i] === 'if') {
        inits.push(guard(1));
        if (version4) locals.push(null);
        continue;
      }
      if (words[i+1] === '(') {
        const call = expr(params,locals);
        assert(call.tag === 4 && call.args.length === 0);
        statements = true;
        inits.push({...call,discard:true});
        // V4 holds the ignored result in an anonymous slot. The raw
        // bootstrap machine simply overwrites eax on the next expression.
        if (version4) locals.push(null);
        continue;
      }
      take('bind');
      const key = name();
      assert(locals.length < 8 && !locals.includes(key) && !params.includes(key));
      take('=');
      inits.push(expr(params,locals));
      locals.push(key);
    }
    data[count] = locals.length;
    take('return');
    const result = expr(params,locals);
    take('}');
    names.set(id,frames.length);
    frames.push({params,inits,result});
  }
  take('return');
  const root = expr();
  assert(frames.length && i === words.length && data.length <= 246);
  if (loop) assert(nodes <= 61);
  const tree = statements && !version4 ? undefined : Buffer.from([version4 ? 4 : 128,frames.length,...frames.map(f => f.params.length),...data]);

  if (version4) return {tree,frames,root,measure,loop,statements};

  // Match every byte of bootstrap/compiler.runelle's direct-return ABI.
  // Never pass this reference buffer or the compiler's raw output to a linker.
  const bytes = [], starts = [];
  const emit = hex => bytes.push(...Buffer.from(hex,'hex'));
  const word = n => bytes.push(n&255,n>>>8&255,n>>>16&255,n>>>24);
  function fix(site) {
    const displacement = bytes.length-site-4;
    for (let j=0; j<4; j++) bytes[site+j] = (displacement >>> (j*8)) & 255;
  }
  function code({tag,value,args,yes,no},arity) {
    if (!tag) { emit('b8'); word(value); return; }
    if (tag === 5 || tag === 9) {
      emit('8b45');
      bytes.push(tag === 5 ? 8*(1+arity-value) : 256-8*(1+value));
      return;
    }
    if (tag === 4) {
      for (const arg of args) { code(arg,arity); emit('50'); }
      emit('41ffce7909b90500000041ff5720e8');
      word(starts[value]-bytes.length-4);
      emit('41ffc6');
      return;
    }
    code(args[0],arity); emit('50'); code(args[1],arity);
    if (tag === 11 || tag === 12) {
      emit('89c25839d00f'+(tag === 11 ? '9c' : '94')+'c00fb6c085c00f84');
      const alt = bytes.length;
      word(0);
      for (const statement of yes) code(statement,arity);
      emit('e9');
      const end = bytes.length;
      word(0);
      fix(alt);
      for (const statement of no) code(statement,arity);
      fix(end);
      return;
    }
    emit('89c258'+['','01d0','29d0','0fafc2'][tag]+'7109b90300000041ff5720');
  }
  for (const {params,inits,result} of frames) {
    const n = params.length;
    starts.push(bytes.length);
    if (n) emit('554889e5');
    let live = 0;
    for (const init of inits) {
      code(init,n);
      if (init.discard) continue;
      if (!n && live === 0) emit('554889e5');
      emit('50');
      live++;
    }
    code(result,n);
    emit('59'.repeat(live));
    if (n || live) emit('5d');
    emit(n ? 'c21000' : 'c3');
  }
  const entry = Buffer.alloc(11);
  entry.write('41be00020000e9','hex');
  entry.writeInt32LE(bytes.length,7);
  code(root,0); emit('c3');
  const blob = Buffer.concat([entry,Buffer.from(bytes)]);

  // Version 4 charges one visit per expression before children. Bootstrap
  // has no such charge. Its depth and loop guards cannot fire in this DAG.
  function measure(budget=Infinity) {
    let visits = 0;
    function visit({tag,value,args,yes,no},params=[],locals=[]) {
      assert(visits < 100000);
      if (visits === budget) throw 'Limit';
      visits++;
      if (!tag) return BigInt(value);
      if (tag === 5) return params[value];
      if (tag === 9) return locals[value];
      const values = args.map(arg => visit(arg,params,locals));
      function invoke(actual) {
        const f = frames[value], slots = [];
        for (const init of f.inits) {
          const result = visit(init,actual,slots);
          if (!init.discard) slots.push(result);
          else if (version4) slots.push(undefined);
        }
        return visit(f.result,actual,slots);
      }
      if (tag === 4) return invoke(values);
      const [a,b] = values;
      if (tag === 11 || tag === 12) {
        const chosen = (tag === 11 ? a < b : a === b) ? yes : no;
        for (const statement of chosen) visit(statement,params,locals);
        return 0n;
      }
      if (tag === 10) {
        if (a < 0n || a > 10000n) throw 'Limit';
        let accumulator = b;
        for (let index=0n; index<a; index++) accumulator = invoke([accumulator,index]);
        return accumulator;
      }
      const v = tag === 1 ? a+b : tag === 2 ? a-b : a*b;
      if (v < -2147483648n || v > 2147483647n) throw 'Overflow';
      return v;
    }
    try { return [Number(visit(root)),visits]; }
    catch (fault) {
      if (fault !== 'Overflow' && fault !== 'Limit') throw fault;
      return [fault,visits];
    }
  }
  return {tree,blob,measure,frames,root};
}

module.exports = { inspect };
