'use strict';
// Trusted stage zero. Like bootstrap/seed.js, buffer the entire translation.
const fs = require('node:fs');
const services = new Map([['read',[0,0]], ['write',[1,8]], ['get',[1,16]],
  ['put',[2,24]], ['abort',[1,32]]]);
const binary = new Map([
  ['add',['adds w0, w0, w1','b.vs Loverflow']],
  ['sub',['subs w0, w0, w1','b.vs Loverflow']],
  ['mul',['smull x0, w0, w1','cmp x0, w0, sxtw','b.ne Loverflow']],
  ['band',['and w0, w0, w1']], ['shr',['lsr w0, w0, w1']],
  ['lt',['cmp w0, w1','cset w0, lt']], ['eq',['cmp w0, w1','cset w0, eq']]
]);

class Invalid extends Error {}
function emit(source) {
  const tokens = source.match(/[a-z]+|Int|[0-9]+|[^ \t\r\n]/g) || [];
  const arts = new Map(), lines = [];
  let i = 0, serial = 0, params = [];
  const label = () => 'Lrun' + serial++;
  const out = (...s) => lines.push(...s);
  function requireThat(ok) {
    if (!ok) throw new Invalid('Invalid or unsupported source at token ' + i);
  }
  function take(t) { requireThat(tokens[i] === t); i++; }
  function name() {
    const t = tokens[i++];
    requireThat(t && /^[a-z]+$/.test(t));
    return t;
  }
  function service(offset) { out('ldr x16, [x28, #' + offset + ']', 'blr x16'); }
  function expression(depth) {
    requireThat(depth <= 128);
    if (tokens[i] === '-' || /^\d+$/.test(tokens[i])) {
      const negative = tokens[i] === '-';
      if (negative) i++;
      requireThat(/^\d+$/.test(tokens[i]));
      const n = Number(tokens[i++]) * (negative ? -1 : 1);
      requireThat((n | 0) === n);
      out('movz w0, #' + (n & 65535), 'movk w0, #' + (n >>> 16) + ', lsl #16');
      return;
    }
    const t = name();
    if (tokens[i] !== '(') {
      const index = params.indexOf(t);
      requireThat(index >= 0);
      out('ldr w0, [x29, #' + (16 * (params.length - index)) + ']');
      return;
    }
    take('(');
    const art = arts.get(t), svc = services.get(t);
    requireThat(art || svc || binary.has(t));
    const count = art ? art.count : svc ? svc[0] : 2;
    for (let j = 0; j < count; j++) {
      if (j) take(',');
      expression(depth + 1);
      if (art || j + 1 < count) out('str w0, [sp, #-16]!');
    }
    take(')');
    if (art) {
      out('subs w27, w27, #1','b.mi Ldepth','bl ' + art.target,'add w27, w27, #1');
      if (count) out('add sp, sp, #' + count * 16);
    } else {
      if (count === 2) out('mov w1, w0','ldr w0, [sp], #16');
      if (svc) service(svc[1]);
      else out(...binary.get(t));
    }
  }
  function block(depth) {
    requireThat(depth <= 128);
    take('{');
    while (tokens[i] !== '}' && tokens[i] !== 'return') {
      const op = tokens[i];
      if (op !== 'while' && op !== 'if') {
        expression(depth);
        continue;
      }
      i++;
      const start = label(), other = label(), end = label();
      out(start + ':');
      expression(depth + 1);
      out('cbz w0, ' + other);
      block(depth + 1);
      if (op === 'while') out('b ' + start, other + ':');
      else {
        take('else');
        out('b ' + end, other + ':');
        block(depth + 1);
        out(end + ':');
      }
    }
    if (!depth) { take('return'); expression(0); }
    take('}');
  }
  const enter = ['stp x29, x30, [sp, #-16]!', 'mov x29, sp'];
  const leave = ['ldp x29, x30, [sp], #16', 'ret'];
  requireThat(source.length <= 65536);
  take('system');
  out('.text','.p2align 2','.globl _blobcode','_blobcode:',...enter,
    'str x27, [sp, #-16]!','mov w27, #512','bl Lentry','ldr x27, [sp], #16',...leave,
    'Loverflow:', 'mov w0, #3','b Lfail','Ldepth:', 'mov w0, #5','Lfail:');
  service(32);
  out('brk #0');
  while (tokens[i] === 'art') {
    take('art');
    const t = name();
    requireThat(!arts.has(t) && !services.has(t) && !binary.has(t));
    params = [];
    take('(');
    while (tokens[i] !== ')') {
      if (params.length) take(',');
      const p = name();
      requireThat(params.length < 4 && !params.includes(p));
      params.push(p);
      take(':'); take('Int');
    }
    take(')'); take('-'); take('>'); take('Int');
    requireThat(t !== 'main' || !params.length);
    const target = t === 'main' ? 'Lentry' : label();
    arts.set(t,{target, count:params.length});
    out(target + ':',...enter);
    block(0);
    out(...leave);
  }
  if (!arts.has('main')) {
    take('return');
    params = [];
    out('Lentry:',...enter);
    expression(0);
    out(...leave);
  }
  requireThat(i === tokens.length);
  return lines.join('\n') + '\n';
}
module.exports = { emit };
if (require.main === module) {
  try {
    if (process.argv.length !== 3) throw new Invalid('Usage: node emit.js FILE');
    process.stdout.write(emit(fs.readFileSync(process.argv[2], 'latin1')));
  } catch (e) {
    if (!(e instanceof Invalid)) throw e;
    console.error(e.message);
    process.exitCode = 2;
  }
}
