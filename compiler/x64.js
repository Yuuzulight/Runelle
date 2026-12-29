'use strict';

const { verify } = require('./scalar');

// One read/execute section. Only calls to system import thunks need REL32.
function coff(code, imports) {
  const symbols = 60 + code.length + imports.length * 10;
  const names = symbols + 18 * (imports.length + 1);
  const out = Buffer.alloc(names + 4 + imports.reduce((n,[,s]) => n+s.length+1,0));
  const u16 = (p,v) => out.writeUInt16LE(v,p);
  const u32 = (p,v) => out.writeUInt32LE(v,p);
  u16(0,0x8664); u16(2,1); u32(8,symbols); u32(12,imports.length+1);
  out.write('.text',20);
  u32(36,code.length); u32(40,60); u32(44,60+code.length);
  u16(52,imports.length); u32(56,0x60500020);
  out.set(code,60);
  out.write('start',symbols); u16(symbols+12,1); out[symbols+16] = 2;
  u32(names,out.length-names);
  let offset = 4;
  imports.forEach(([at,name],i) => {
    const r = 60 + code.length + i*10, s = symbols + (i+1)*18;
    u32(r,at); u32(r+4,i+1); u16(r+8,4);
    u32(s+4,offset); out[s+16] = 2;
    offset += out.write(name,names+offset)+1;
  });
  return out;
}

function encode(ir, sysv, pair=false) {
  verify(ir);
  if (pair) {
    // The closed root is a signature witness. Only its two literal
    // arguments may be replaced, never arbitrary expressions or effects.
    const [op,type,id,args] = ir.at(-1)[2];
    if (!sysv || op !== 'call' || type !== 'Int' || id !== ir.length-2 ||
        args.length !== 2 || !args.every(([o,t,v]) => o === 'const' && t === 'Int' && v === 0))
      throw new Error('Invalid pair entry');
  }
  const bytes = [], labels = new Map(), refs = [], imports = [];
  const emit = hex => bytes.push(...Buffer.from(hex,'hex'));
  const word = v => bytes.push(v&255,v>>>8&255,v>>>16&255,v>>>24);
  const mark = key => labels.set(key,bytes.length);
  function branch(hex,key) {
    emit(hex); refs.push([bytes.length,key]); word(0);
  }
  function system(name) {
    emit('e8'); imports.push([bytes.length,name]); word(0);
  }
  function finish() {
    const code = Buffer.from(bytes);
    for (const [at,key] of refs) {
      if (!labels.has(key)) throw new Error('Missing label');
      code.writeInt32LE(labels.get(key)-at-4,at);
    }
    return sysv ? code : coff(code,imports);
  }

  if (pair) {
    // verify() and the pair gate prove the entry is (Int,Int)->Int.
    // Restrict both the repeat inputs and the step to permutations of
    // their own two parameters. Any additional expression needs the
    // ordinary frame, fuel accounting and nonlocal fault path.
    const [op,,stepId,inputs] = ir.at(-2)[2];
    const permutation = args => args.every(t => t[0] === 'param') && args[0][2] !== args[1][2];
    if (op === 'repeat' && permutation(inputs)) {
      const step = ir[stepId][2];
      if (step[0] === 'add' && permutation(step[3])) {
        // The call, its two arguments, repeat and both inputs cost six.
        // No continuation observes remaining fuel. Charge via the exact
        // step threshold and replay potential faults in evaluation order.
        const steps = Math.floor((10000-6)/3);
        if (inputs[0][2] === 1) emit('87fe'); // xchg esi,edi
        emit('81ff'); word(steps); branch('0f87','slow'); // unsigned, includes negative counts
        emit('8d47ff0fafc7d1e8'); // eax = n*(n-1)/2, fits for n <= steps
        emit('01f0'); branch('0f80','slow'); // monotone prefixes, checked seed + sum
        emit('4898c3'); // cdqe; ret

        mark('slow');
        emit('81ff'); word(10000); branch('0f87','Limit');
        emit('89f031c9'); // eax = seed, ecx = next index
        mark('again');
        emit('81f9'); word(steps); branch('0f84','Limit');
        emit('01c8'); branch('0f80','Overflow');
        emit('ffc139f9'); branch('0f82','again');
        emit('4898c3');
        mark('Overflow'); emit('b8'); word(0x80000000); emit('c3');
        mark('Limit'); emit('b8'); word(0x80000002); emit('c3');
        return finish();
      }
    }
  }

  // SysV execute(void) preserves the caller's frame and r12. Align before
  // calling the private root. r12 anchors recovery through nested faults.
  if (sysv) emit('5541544883ec08'); // push rbp; push r12; sub rsp,8
  emit('4989e441bb10270000'); // r12 = initial rsp, r11d = fuel
  if (pair) {
    // Reserve the root call and two argument charges. No fault can
    // occur in these three nodes from a fresh 10000-unit budget.
    emit('4183eb035756'); // sub r11d,3; push rdi; push rsi
    branch('e8',ir.length-2);
  } else branch('e8',ir.length-1);
  emit('4898'); // sign extend eax
  branch('e9','write');
  for (const [i,key] of ['Overflow','Division','Limit'].entries()) {
    mark(key); emit('b8'); word(0x80000000+i); branch('e9','write');
  }
  mark('write');
  if (sysv) {
    emit('4c89e44883c408415c5dc3'); // rsp=r12; add rsp,8; pop r12; pop rbp; ret
  } else {
    // Restore stack even after nonlocal faults. Shadow space, fifth argument,
    // result at +40, bytes written at +48. Exit with WriteFile failure status.
    emit('4c89e44883e4f04883ec404889442428b9f5ffffff');
    system('GetStdHandle');
    emit('4889c1488d54242841b8080000004c8d4c243048c744242000000000');
    system('WriteFile');
    emit('31c985c00f94c1');
    system('ExitProcess');
    emit('0f0b');
  }

  for (const [id,[params,,body]] of ir.entries()) {
    if (pair && id === ir.length-1) break;
    mark(id);
    emit('554889e5'); // push rbp, mov rbp,rsp
    function expr([op,,k,args]) {
      emit('41ffcb'); branch('0f88','Limit'); // dec r11d, js
      const end = Symbol(), alt = Symbol();
      if (op === 'const') { emit('b8'); word(k); return; }
      if (op === 'param') {
        emit('8b85'); word(16+8*(params.length-1-k)); return;
      }
      if (op === 'if') {
        expr(args[0]); emit('85c0'); branch('0f84',alt);
        expr(args[1]); branch('e9',end);
        mark(alt); expr(args[2]); mark(end); return;
      }
      for (const arg of args) { expr(arg); emit('50'); }
      if (op === 'call') {
        branch('e8',k); emit('4881c4'); word(args.length*8); return;
      }
      if (op === 'repeat') {
        // Stack top to bottom: index, accumulator, count. First two are
        // already in the callee argument layout.
        emit('817c240810270000'); branch('0f87','Limit');
        // Inline a pure two-parameter sum. The three charges precede
        // the only possible arithmetic fault. No calls clobber registers.
        const [step,,,terms] = ir[k][2];
        if (sysv && step === 'add' && terms.every(t => t[0] === 'param')) {
          emit('585a31c9'); // eax = seed, edx = count, ecx = index
          const indexUses = terms[0][2]+terms[1][2];
          if (indexUses === 1) {
            // x+i or i+x. At 0 <= n <= 10000 both 3*n and n*(n-1)
            // fit i32. Prefix sums never decrease, so a checked final
            // sum proves every addition safe. Replay either potential
            // fault from the untouched seed, count, index and fuel.
            emit('448d0452'); // lea r8d,[rdx+rdx*2]
            emit('4539c3'); branch('0f82',alt); // cmp r11d,r8d; jb
            emit('448d4aff440fafca41d1e9'); // r9d = (n-1)*n >> 1
            emit('4101c1'); branch('0f80',alt); // add r9d,eax; jo
            emit('4529c34489c8'); branch('e9',end); // commit fuel and sum
          }
          mark(alt); emit('39d1'); branch('0f84',end);
          emit('4183eb03'); branch('0f88','Limit');
          if (indexUses === 2) emit('89c8'); // mov eax,ecx for i+i
          emit(indexUses === 0 ? '01c0' : '01c8'); // x+x or eax+i
          branch('0f80','Overflow');
          emit('ffc1'); branch('e9',alt);
          mark(end); return;
        }
        emit('6a00'); mark(alt);
        emit('8b04243b442410'); branch('0f84',end);
        branch('e8',k); emit('89442408ff0424'); branch('e9',alt);
        mark(end); emit('595859'); return;
      }
      if (op === 'not') { emit('5883f001'); return; }
      emit('5958'); // ecx = right, eax = left
      if (op === 'div') {
        emit('85c9'); branch('0f84','Division');
        emit('83f9ff'); branch('0f85',alt);
        emit('3d00000080'); branch('0f84','Overflow');
        mark(alt); emit('99f7f9'); // cdq, idiv ecx
      } else if (op === 'lt' || op === 'eq') {
        emit('39c8'); emit(op === 'lt' ? '0f9cc0' : '0f94c0'); emit('0fb6c0');
      } else {
        emit({add:'01c8',sub:'29c8',mul:'0fafc1'}[op]);
        branch('0f80','Overflow');
      }
    }
    expr(body); emit('5dc3');
  }
  return finish();
}

module.exports = { object: ir => encode(ir,false), sysvText: ir => encode(ir,true),
  sysvPairText: ir => encode(ir,true,true) };
