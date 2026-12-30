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

// Verified calls only point backwards. Count every invocation, including
// each argument, and take the larger lazy arm. Saturation avoids exponential
// costs for shared callees. Reachable repeats keep ordinary metering.
function visitBound(ir) {
  const costs=[];
  function cost([op,,id,args]) {
    if (op==='repeat') return 10001;
    if (op==='if') return Math.min(10001,1+cost(args[0])+Math.max(cost(args[1]),cost(args[2])));
    const own=op==='call'?1+costs[id]:1;
    return Math.min(10001,args.reduce((n,arg)=>n+cost(arg),own));
  }
  for (const [,,body] of ir) costs.push(cost(body));
  return costs.at(-1);
}

function encode(ir, sysv, pair=false, rotation=false, decision=false, bounded=false, shifts=false, rank=false) {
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
  // d is a positive Int32 power of two. LEA cannot change flags.
  // Select x+d-1 only when x<0, then round down with SAR.
  function dividePower(d) {
    if (d === 1) return;
    emit('85c0'); // test eax,eax
    if (d-1 <= 127) { emit('8d48'); bytes.push(d-1); }
    else { emit('8d88'); word(d-1); } // lea ecx,[rax+d-1], flags preserved
    emit('0f48c1'); // cmovs eax,ecx
    if (d === 2) emit('d1f8');
    else { emit('c1f8'); bytes.push(31-Math.clz32(d)); }
  }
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

  const standalone = ir.length===2 && ir[0][2][0]==='if';
  if (pair && decision && (standalone || (ir.length===3 && ir[0][0].length===1 &&
      ir[0][0][0]==='Int' && ir[0][1]==='Int'))) {
    // Only a terminal call with a single checked binary argument can
    // transfer control to the unary classifier. Both trees are lazy.
    // Verified depth <=32, so even 32 tests per tree cost at most
    // 3 root visits + 64*4 + 4 (call + argument) + 1 (result).
    const param=t=>t[0]==='param';
    function eligible([op,,id,args],entry) {
      if (op==='param' || op==='const') return true;
      if (op==='if') {
        const [test,left,right]=args;
        const [x,y]=test[3];
        return (test[0]==='lt' || test[0]==='eq') && param(x) &&
          (param(y) || y[0]==='const') && eligible(left,entry) && eligible(right,entry);
      }
      if (!entry || op!=='call' || id!==0) return false;
      const [kind,,,terms]=args[0];
      return ['add','sub','mul','div'].includes(kind) &&
        terms.every(param) && terms[0][2]===0 && terms[1][2]===1;
    }
    // Track the only two hazardous divisors down the verified tree.
    // Bit 0 represents zero, bit 1 represents -1. ESI is the unchanged
    // signed second parameter until the terminal arithmetic executes.
    // One continuation and identical literal exits. No branch reordering.
    function commonExit(t) {
      let value;
      while(t[0]==='if') {
        const [,l,r]=t[3],left=l[0]==='const';
        if(left===(r[0]==='const')) return;
        const k=(left?l:r)[2];
        if(value!==undefined && value!==k) return;
        value=k;
        t=left?r:l;
      }
      if(t[0]==='call') return value;
    }
    function compare(x,y) {
      if (param(y)) { emit('39'); bytes.push(0xc0+8*(7-y[2])+7-x[2]); }
      else {
        const k=y[2], short=k>=-128 && k<=127;
        emit(short?'83':'81'); bytes.push(0xff-x[2]);
        if (short) bytes.push(k&255); else word(k);
      }
    }
    // Verified standalone trees only. All paths return, no calls or
    // mutable operands. Keep the original order along the false spine.
    function share(t) {
      const exits=[],tests=[];
      let duplicate=false;
      while(t[0]==='if') {
        const [cond,body,next]=t[3];
        let target=exits.find(e=>require('node:util').isDeepStrictEqual(e.body,body));
        if(!target) {
          target={body,label:Symbol()};
          exits.push(target);
        } else if(body[0]==='if') duplicate=true;
        tests.push([cond,target.label]);
        t=next;
      }
      if(!duplicate) return false;
      for(const [cond,label] of tests) {
        compare(...cond[3]);
        branch(cond[0]==='eq'?'0f84':'0f8c',label);
      }
      tree(t);
      for(const {body,label} of exits) {mark(label);tree(body);}
      return true;
    }
    function tree([op,,id,args],hazards=3,linear=false) {
      if (op==='const') { emit('b8'); word(id); emit('4898c3'); return; }
      if (op==='param') { emit(id===0?'4863c7c3':'4863c6c3'); return; }
      if (op==='if') {
        const [test,left,right]=args;
        const [x,y]=test[3], other=Symbol();
        // Nonnegative index or literal default. Unsigned x < k rejects
        // every negative Int32 for positive signed k. No arm has work
        // to speculate: only a live argument and a literal are selected.
        if(rank==='index' && test[0]==='lt' && y[0]==='const' && y[2]===0 &&
           left[0]==='const' && right[0]==='if') {
          const [upper,inside,outside]=right[3], [v,k]=upper[3];
          if(upper[0]==='lt' && v[2]===x[2] && k[0]==='const' && k[2]>0 &&
             param(inside) && inside[2]===x[2] && outside[0]==='const' && outside[2]===left[2]) {
            compare(v,k);
            emit('b8');word(left[2]);
            emit(x[2]===0?'0f42c7':'0f42c6'); // cmovb eax,edi/esi
            if(left[2]<0) emit('4898');
            return emit('c3');
          }
        }
        compare(x,y);
        if(!linear) branch(test[0]==='lt'?'0f8d':'0f85',other);
        let yes=hazards, no=hazards;
        if (x[2]===1 && y[0]==='const') {
          const passes=v=>test[0]==='lt' ? v<y[2] : v===y[2];
          const selected=(passes(0)?1:0) | (passes(-1)?2:0);
          yes &= selected;
          no &= ~selected;
        }
        if(linear) {
          const exitLeft=left[0]==='const';
          branch(test[0]==='lt'?(exitLeft?'0f8c':'0f8d'):(exitLeft?'0f84':'0f85'),'reject');
          return tree(exitLeft?right:left,exitLeft?no:yes,true);
        }
        tree(left,yes); mark(other); tree(right,no); return;
      }
      const kind=args[0][0];
      if (kind==='div') {
        if (hazards) {
          const safe=Symbol();
          emit('85f6'); branch('0f84','zero');
          emit('83feff'); branch('0f85',safe);
          emit('81ff00000080'); branch('0f84','overflow');
          mark(safe);
        }
        emit('89f899f7fe89c7');
      } else {
        emit({add:'01f7',sub:'29f7',mul:'0faffe'}[kind]);
        branch('0f80','overflow');
      }
      if(!linear) branch('e9','classify');
    }
    if (standalone) {
      // Disable calls. Only total comparisons and atomic returns remain.
      // At most 3 root visits + 32*4 per path + one selected leaf.
      if (eligible(ir[0][2],false)) {
        if((rank!=='share' && rank!=='index')||!share(ir[0][2])) tree(ir[0][2]);
        return finish();
      }
    } else if (eligible(ir[1][2],true) && eligible(ir[0][2],false)) {
      const exit=rank==='guard'?commonExit(ir[1][2]):undefined;
      tree(ir[1][2],3,exit!==undefined); mark('classify');
      const plan=rank && require('./experimental/rank')(ir[0][2]);
      if(plan) {
        if((rank==='range'||rank==='guard') && require('./experimental/rank-range')(ir[1][2],plan.hi)) {
          // 0 <= q < 2*hi. Setting lo's bit raises small q into
          // [lo,2*lo) without changing any higher leading bit.
          if(plan.lo<=127) {emit('83cf');bytes.push(plan.lo);}
          else {emit('81cf');word(plan.lo);}
        } else {
          // Signed clamp to [first/2,last] before BSR (never zero).
          emit('b8');word(plan.lo);emit('39c70f4cf8');
          emit('b8');word(plan.hi);emit('39c70f4ff8');
        }
        emit('0fbdc7');
        if(plan.bias>=-128 && plan.bias<=127) {emit('83c0');bytes.push(plan.bias&255);}
        else {emit('05');word(plan.bias);}
        emit('4898c3');
      } else tree(ir[0][2]);
      if(exit!==undefined) {
        mark('reject');emit('b8');word(exit);emit('4898c3');
      }
      mark('zero'); emit('b801000080c3');
      mark('overflow'); emit('b800000080c3');
      return finish();
    }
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
      // A compound step can use a single accumulator when each right
      // operand is a leaf. Keep the original parameters live until commit.
      // Exclude simple one-operation steps handled by the prior paths.
      const atom = n => n[0] === 'param' || n[0] === 'const';
      // A positive cost proves that every successful path through the
      // step visits exactly this many nodes. Reject unequal arms and
      // variable division. All eligibility checks follow typed verification.
      function cost(node) {
        if (atom(node)) return 1;
        const [op,,,args] = node;
        if (op === 'if') {
          if (args[0][0] !== 'lt' || !args[0][3].every(atom)) return 0;
          const yes = cost(args[1]);
          return yes && yes === cost(args[2]) ? 4+yes : 0;
        }
        if (!['add','sub','mul','div'].includes(op) || !atom(args[1])) return 0;
        if (op === 'div' && (args[1][0] !== 'const' || args[1][2] <= 0)) return 0;
        const left = cost(args[0]);
        return left ? left+2 : 0;
      }
      const price = cost(step);
      if (price > 3) {
        // The entire terminal loop must fit. Otherwise use the unmodified
        // wrapper with original arguments to preserve first-fault order.
        const swapped = inputs[0][2] === 1;
        const maxSteps = Math.floor((10000-6)/price);
        emit(swapped ? '81fe' : '81ff'); word(maxSteps);
        branch('0f87','generic');
        if (swapped) emit('87fe');
        emit('4531c0'); // r8d = index
        function delta([op,,,args]) {
          if ((op !== 'add' && op !== 'sub') ||
              args[0][0] !== 'param' || args[1][0] !== 'const') return;
          const k = args[1][2];
          if (op === 'sub' && k === -2147483648) return;
          return op === 'add' ? k : -k;
        }
        // Fixed circular successor. The count gate above pays all
        // seven visits. Reject noncanonical signed seeds to index zero.
        if (rotation && step[0]==='if') {
          const [test,yes,no]=step[3];
          const [x,last]=test[3];
          const k=last[2];
          if (x[0]==='param' && x[2]===0 && last[0]==='const' && k>0 &&
              delta(yes)===1 && delta(no)===-k && yes[3][0][2]===0 && no[3][0][2]===0) {
            if (k<=127) { emit('83fe'); bytes.push(k); }
            else { emit('81fe'); word(k); }
            branch('0f87','test');
            emit('8d0437'); // unsigned seed+n <= INT_MAX+1427
            if ((k & (k+1))===0) {
              if (k<=127) { emit('83e0'); bytes.push(k); }
              else { emit('25'); word(k); }
            } else {
              emit('b9'); word(k+1);
              emit('31d2f7f189d0'); // unsigned remainder
            }
            emit('c3'); // eax is in [0,k], already zero extended
          }
        }
        // Only the entire step may use this guard. For any sequence of
        // k choices, total displacement lies between k*min(a,b,0) and
        // k*max(a,b,0). Include either next choice, even the untaken one.
        // All products are exact JS integers (maxSteps <= 10000).
        if (step[0] === 'if' && permutation(step[3][0][3])) {
          const [test,yes,no] = step[3];
          const a = delta(yes), b = delta(no);
          if (a !== undefined && b !== undefined && yes[3][0][2] === 0 && no[3][0][2] === 0) {
            const lo = -2147483648 - maxSteps*Math.min(0,a,b);
            const hi = 2147483647 - maxSteps*Math.max(0,a,b);
            if (lo <= hi) {
              // Failure reaches the original checked loop at index zero.
              function compareSeed(limit) {
                if (limit >= -128 && limit <= 127) { emit('83fe'); bytes.push(limit&255); }
                else { emit('81fe'); word(limit); }
              }
              compareSeed(lo); branch('0f8c','test');
              compareSeed(hi); branch('0f8f','test');
              emit('85ff'); branch('0f84','done');
              // For d=x-i the two updates are +A and -B. Inside
              // [-B,A) this rotates modulo A+B. Outside, a single arm
              // repeats until entry. See experimental/ROTATION.md for the range proof.
              if (rotation && test[3][0][2] === 0 && a>1 && b<=0 &&
                  maxSteps*(a-b)<=2147483647) {
                function product(reg,k) {
                  const short = k>=-128 && k<=127;
                  emit((short?'6b':'69')+reg);
                  if (short) bytes.push(k&255); else word(k);
                }
                product('c7',a); emit('01f039f8'); // eax=seed+n*a
                branch('0f8c','positive_only');
                product('cf',b); emit('01f139f9'); // ecx=seed+n*b
                branch('0f8d','negative_only');
                emit('29f8b9'); word(1-b); // eax-=n, ecx=B
                emit('01c829cfb9'); word(a-b); // eax+=B, edi-=B, ecx=W
                emit('31d2f7f18d0417'); // unsigned remainder + n-B
                mark('positive_only'); emit('4898c3');
                mark('negative_only'); emit('4863c1c3');
              } else {
                mark('bounded');
                emit(test[3][0][2] === 0 ? '4439c6' : '4139f0');
                emit('8d86'); word(a); // lea eax,[rsi+a]
                emit('8db6'); word(b); // lea esi,[rsi+b], preserves flags
                emit('0f4cf0'); // cmovl esi,eax
                emit('41ffc04139f8'); branch('0f82','bounded');
                emit('4863c6c3'); // movsxd rax,esi; ret
              }
            }
          }
        }
        mark('test');
        emit('4139f8'); branch('0f84','done'); // cmp r8d,edi
        function load([op,,value],right) {
          if (op === 'const') { emit(right ? 'b9' : 'b8'); word(value); }
          else if (value === 0) emit(right ? '89f1' : '89f0'); // esi
          else emit(right ? '4489c1' : '4489c0'); // r8d
        }
        // Without a range proof, select only a literal delta before arithmetic.
        function selectDelta([test,yes,no]) {
          if (!permutation(test[3])) return false;
          const a = delta(yes), b = delta(no);
          if (a === undefined || b === undefined || yes[3][0][2] !== no[3][0][2]) return false;
          emit(test[3][0][2] === 0 ? '4439c6' : '4139f0'); // cmp esi,r8d or reverse
          emit('b8'); word(a); emit('b9'); word(b); // mov preserves flags
          emit('0f4dc1'); // cmovge eax,ecx
          emit(yes[3][0][2] === 0 ? '01f0' : '4401c0'); // add eax,esi or r8d
          branch('0f80','stepOverflow');
          return true;
        }
        function evaluate(node) {
          if (atom(node)) return load(node,false);
          const [op,,,args] = node;
          if (op === 'if') {
            if (selectDelta(args)) return;
            const other = Symbol(), end = Symbol();
            const [left,right] = args[0][3];
            load(left,false);
            load(right,true);
            emit('39c8'); branch('0f8d',other);
            evaluate(args[1]); branch('e9',end);
            mark(other); evaluate(args[2]); mark(end);
            return;
          }
          evaluate(args[0]);
          if (op === 'div') {
            // cost() proves a positive Int literal. The original tree
            // still pays for both operands. Bias negative numerators
            // before sar so signed division truncates towards zero.
            const d = args[1][2];
            if ((d & (d-1)) === 0) {
              return dividePower(d);
            }
          }
          load(args[1],true);
          if (op === 'div') emit('99f7f9'); // positive literal excludes both idiv faults
          else {
            emit({add:'01c8',sub:'29c8',mul:'0fafc1'}[op]);
            branch('0f80','stepOverflow');
          }
        }
        evaluate(step);
        emit('89c641ffc0'); branch('e9','test'); // esi = eax; ++r8d
        mark('done'); emit('4863c6c3'); // movsxd rax,esi; ret
        mark('stepOverflow'); emit('b8'); word(0x80000000); emit('c3');
        mark('generic');
      }
    }
  }

  // The private pair entry always starts with 10,000 fuel. No program
  // can read unused fuel. Only omit per-node checks if Limit is impossible.
  const proved=bounded && pair && visitBound(ir)<=10000;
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
      if (!proved) { emit('41ffcb'); branch('0f88','Limit'); }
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
      // The bound already counts this literal. It is pure and excludes
      // both division faults. The numerator still executes exactly once.
      if (shifts && proved && op==='div' && args[1][0]==='const') {
        const d=args[1][2];
        if (d>0 && (d & (d-1))===0) {
          expr(args[0]);
          return dividePower(d);
        }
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
  sysvShiftText: ir => encode(ir,true,true,false,true,true,true),
  sysvBoundedText: ir => encode(ir,true,true,false,true,true),
  sysvIndexText: ir => encode(ir,true,true,false,true,false,false,ir.length===2?'index':'guard'),
  sysvShareText: ir => encode(ir,true,true,false,true,false,false,ir.length===2?'share':'guard'),
  sysvGuardText: ir => encode(ir,true,true,false,true,false,false,'guard'),
  sysvRankRangeText: ir => encode(ir,true,true,false,true,false,false,'range'),
  sysvRankText: ir => encode(ir,true,true,false,true,false,false,true),
  sysvDecisionText: ir => encode(ir,true,true,false,true),
  sysvRotationText: ir => encode(ir,true,true,true),
  sysvPairText: ir => encode(ir,true,true) };
