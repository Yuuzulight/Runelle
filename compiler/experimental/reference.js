'use strict';

// Test-only independent encoding oracle. GNU as chooses the instruction
// encodings and resolves symbolic branches. No source strings enter assembly.
function assembly(ir,pair=false,rotation=false,decision=false,bounded=false,shifts=false,rank=false) {
  // Independent budget oracle. Simulate spending down with exact BigInt
  // charges. Both possible continuations must fit the remaining budget.
  const debits=[];
  function spend([op,,id,children],available) {
    const left=available-1n;
    if (op==='repeat') return left-10001n;
    if (op==='if') {
      const after=spend(children[0],left);
      const a=spend(children[1],after),b=spend(children[2],after);
      return a<b?a:b;
    }
    const rest=children.reduce((fuel,t)=>spend(t,fuel),left);
    return op==='call'?rest-debits[id]:rest;
  }
  if (bounded && pair && ir.length>2)
    for (const f of ir) debits.push(-spend(f[2],0n));
  const metered=!debits.length || debits.at(-1)>10000n;
  const out = [];
  const emit = (...instructions) => out.push(...instructions);
  emit('.intel_syntax noprefix','.text','push rbp','push r12','sub rsp,8',
    'mov r12,rsp','mov r11d,10000');
  if (pair) {
    const entry = ir.at(-1)[2][2];
    require('node:assert/strict').deepEqual(ir.at(-1),[[],'Int',['call','Int',ir.length-2,
      [['const','Int',0,[]],['const','Int',0,[]]]]]);
    require('node:assert/strict').deepEqual(ir[entry][0],['Int','Int']);
    // Independent exact typed patterns, including the operation arguments.
    const { isDeepStrictEqual: same } = require('node:util');
    const parameter = i => ['param','Int',i,[]];
    const orders = [[parameter(0),parameter(1)],[parameter(1),parameter(0)]];
    if (decision && ((entry===0 && ir[entry][2][0]==='if') ||
        (entry===1 && same(ir[0].slice(0,2),[['Int'],'Int'])))) {
      const lines=['.intel_syntax noprefix','.text'];
      let serial=0;
      function atom(t) {
        if (same(t,parameter(0))) return 'edi';
        if (same(t,parameter(1))) return 'esi';
        if (same(t,['const','Int',t[2],[]])) return String(t[2]);
      }
      // Independently intersect signed intervals and exact exclusions
      // along the path. Parameter-to-parameter comparisons give no facts.
      function canFault(path) {
        let lo=-2147483648n, hi=2147483647n;
        const excluded=new Set();
        for (const [cond,truth] of path) {
          const [x,y]=cond[3];
          if (!same(x,parameter(1)) || y[0]!=='const') continue;
          const k=BigInt(y[2]);
          if (cond[0]==='eq' && !truth) excluded.add(k);
          else {
            if ((cond[0]==='eq'||!truth) && lo<k) lo=k;
            const upper=cond[0]==='eq'?k:k-1n;
            if (truth && hi>upper) hi=upper;
          }
        }
        return [0n,-1n].some(k=>lo<=k && k<=hi && !excluded.has(k));
      }
      const transfers=[],returns=[],spans=[];
      function renderTree(t,root,path=[]) {
        const value=atom(t);
        if (value!==undefined) {
          if(rank==='guard' && root) returns.push(t);
          if (value==='esi' || value==='edi') lines.push('movsxd rax,'+value);
          else lines.push('mov eax,'+value,'cdqe');
          lines.push('ret');
          return true;
        }
        if (t[0]==='if') {
          const [cond,l,r]=t[3], tag='else'+serial++;
          const [x,y]=cond[3].map(atom);
          if (!['edi','esi'].includes(x) || y===undefined || !['eq','lt'].includes(cond[0])) return false;
          lines.push('cmp '+x+','+y,'{disp32} '+(cond[0]==='eq'?'jne ':'jge ')+tag);
          const start=lines.length;
          if (!renderTree(l,root,[...path,[cond,true]])) return false;
          if((rank==='share'||rank==='index') && entry===0 && path.every(([,truth])=>!truth))
            spans.push([start,lines.length]);
          lines.push(tag+':');
          return renderTree(r,root,[...path,[cond,false]]);
        }
        for (const op of ['add','sub','mul','div']) {
          if (!root || !same(t,['call','Int',0,[[op,'Int',null,orders[0]]]])) continue;
          if(rank==='range'||rank==='guard') transfers.push({op,path,start:lines.length});
          const label='ok'+serial++;
          if (op==='div') {
            if (canFault(path)) lines.push('test esi,esi','{disp32} je zero','cmp esi,-1',
              '{disp32} jne '+label,'cmp edi,-2147483648','{disp32} je overflow',label+':');
            lines.push('mov eax,edi','cdq','idiv esi','mov edi,eax');
          } else lines.push((op==='mul'?'imul':op)+' edi,esi','{disp32} jo overflow');
          if(rank==='guard') transfers.at(-1).end=lines.length;
          lines.push('{disp32} jmp classify');
          return true;
        }
        return false;
      }
      if (entry===0) {
        if (renderTree(ir[entry][2],false)) {
          // Independent peephole over the fully laid out signed branches.
          function finish(listing) {
            if(rank==='index') for(let i=0;i+12<listing.length;i++) {
              const block=listing.slice(i,i+13);
              if(!['cmp edi,0','cmp esi,0'].includes(block[0])) continue;
              const reg=block[0].slice(4,7),fallback=block[2].slice(8);
              const high=block[6].slice(8);
              if(!/^[1-9][0-9]*$/.test(high)) continue;
              const first=block[5].slice(0,-1),last=block[10].slice(0,-1);
              if(!same(block,['cmp '+reg+',0','{disp32} jge '+first,'mov eax,'+fallback,
                'cdqe','ret',first+':','cmp '+reg+','+high,'{disp32} jge '+last,
                'movsxd rax,'+reg,'ret',last+':','mov eax,'+fallback,'cdqe']) ||
                listing[i+13]!=='ret') continue;
              listing.splice(i,14,block[6],block[2],'cmovb eax,'+reg,
                ...(Number(fallback)<0?['cdqe']:[]),'ret');
            }
            return listing.concat('').join('\n');
          }
          // Compare symbolic instruction spans independently of IR
          // equality. Renumber internal labels relative to each arm.
          if(spans.length) {
            const blocks=new Map(),head=lines.slice(0,2);
            let shared=false;
            for(const [start,end] of spans) {
              const arm=lines.slice(start,end);
              const labels=new Map();
              const key=arm.join('\n').replace(/else[0-9]+/g,id=>{
                if(!labels.has(id)) labels.set(id,labels.size);
                return 'local'+labels.get(id);
              });
              if(!blocks.has(key)) blocks.set(key,{label:'body'+blocks.size,arm});
              else if(labels.size) shared=true;
              const op=lines[start-1].includes(' jne ')?'je':'jl';
              head.push(lines[start-2],'{disp32} '+op+' '+blocks.get(key).label);
            }
            if(shared) {
              head.push(...lines.slice(spans.at(-1)[1]+1));
              for(const {label,arm} of blocks.values()) head.push(label+':',...arm);
              return finish(head);
            }
          }
          return finish(lines);
        }
      } else if (renderTree(ir[entry][2],true)) {
        // The unique transfer path accounts for all internal nodes
        // iff there is exactly one atomic return per test on it.
        let rejection=[];
        if(rank==='guard' && transfers.length===1 && returns.length &&
           returns.length===transfers[0].path.length && returns[0][0]==='const' &&
           returns.every(t=>same(t,returns[0]))) {
          const {path,start,end}=transfers[0],arith=lines.slice(start,end);
          lines.length=2;
          for(const [cond,pass] of path) {
            const fail=cond[0]==='lt'?(pass?'jge':'jl'):(pass?'jne':'je');
            lines.push('cmp '+cond[3].map(atom).join(','),'{disp32} '+fail+' reject');
          }
          lines.push(...arith);
          rejection=['reject:','mov eax,'+atom(returns[0]),'cdqe','ret'];
        }
        lines.push('classify:');
        const code=rank && require('./rank-reference')(ir[0][2],transfers);
        if(code) lines.push(...code);
        if (code || renderTree(ir[0][2],false)) return lines.concat(rejection,'zero: mov eax,2147483649',
          'ret','overflow: mov eax,2147483648','ret','').join('\n');
      }
    }
    const target = ir[entry][2][2];
    const order = orders.findIndex(args=>same(ir[entry][2],['repeat','Int',target,args]));
    if (order >= 0 && orders.some(args=>same(ir[target],
        [['Int','Int'],'Int',['add','Int',null,args]]))) {
      return ['.intel_syntax noprefix','.text',...(order ? ['xchg esi,edi'] : []),
        'cmp edi,3331','{disp32} ja replay','lea eax,[rdi-1]','imul eax,edi',
        'shr eax,1','add eax,esi','{disp32} jo replay','cdqe','ret',
        'replay: cmp edi,10000','{disp32} ja limit','mov eax,esi','xor ecx,ecx',
        'loop_step: cmp ecx,3331','{disp32} je limit','add eax,ecx','{disp32} jo overflow',
        'inc ecx','cmp ecx,edi','{disp32} jb loop_step','cdqe','ret',
        'overflow: mov eax,2147483648','ret','limit: mov eax,2147483650','ret',''].join('\n');
    }
    if (order >= 0) {
      const step = ir[target][2];
      const leaf = n => n[1] === 'Int' && (same(n,parameter(0)) || same(n,parameter(1)) ||
        same(n,['const','Int',n[2],[]]));
      const code = [...(order ? ['xchg esi,edi'] : []),'xor r8d,r8d',
        'test_index: cmp r8d,edi','{disp32} je finish'];
      let id = 0;
      // Try to construct the whole typed listing. Discard partial output
      // on any unsupported operand or operation.
      function render(n,dest='eax') {
        const [op,t,k,a] = n;
        if (leaf(n)) {
          code.push('mov '+dest+','+(op==='const' ? k : ['esi','r8d'][k]));
          return true;
        }
        if (t !== 'Int' || dest !== 'eax') return false;
        if (op === 'if' && a[0][0] === 'lt' && a[0][1] === 'Bool' && a[0][3].every(leaf)) {
          if (rotation && n===step) {
            const last=a[0][3][1][2];
            const literal=v=>['const','Int',v,[]];
            const shifts=v=>[['add','Int',null,[parameter(0),literal(v)]],
              ['sub','Int',null,[parameter(0),literal(-v)]]];
            if (last>0 && same(a[0][3],[parameter(0),literal(last)]) &&
                shifts(1).some(t=>same(t,a[1])) && shifts(-last).some(t=>same(t,a[2]))) {
              const width=BigInt(last)+1n;
              const mask=/^10*$/.test(width.toString(2));
              code.splice(code.indexOf('test_index: cmp r8d,edi'),0,
                'cmp esi,'+last,'{disp32} ja test_index','lea eax,[rdi+rsi]',
                ...(mask ? ['and eax,'+last] :
                  ['mov ecx,'+width,'xor edx,edx','div ecx','mov eax,edx']),'ret');
            }
          }
          const order = orders.findIndex(pair=>same(pair,a[0][3]));
          if (order >= 0) {
            // Recognize exact typed trees and check negation in BigInt.
            for (const base of [0,1]) {
              const values = a.slice(1).map(arm=>{
                const v=arm[3][1]?.[2];
                for (const op of ['add','sub']) {
                  if (same(arm,[op,'Int',null,[parameter(base),['const','Int',v,[]]]]))
                    return op==='sub' ? -BigInt(v) : BigInt(v);
                }
              });
              if (values.every(v=>v!==undefined && BigInt.asIntN(32,v)===v)) {
                if (n === step && base === 0) {
                  // Independently intersect the safe seed intervals for
                  // every prefix length using exact integer arithmetic.
                  let low=-2147483648n, high=2147483647n;
                  for (let left=9994,k=1n; left>=minimum; left-=minimum,k++) {
                    for (const v of values) {
                      const lower=-2147483648n-k*v, upper=2147483647n-k*v;
                      if (lower>low) low=lower;
                      if (upper<high) high=upper;
                    }
                  }
                  if (low<=high) {
                    const address=v=>'[rsi'+(v<0n?'':'+')+v+']';
                    code.splice(code.indexOf('test_index: cmp r8d,edi'),0,
                      'cmp esi,'+low,'{disp32} jl test_index',
                      'cmp esi,'+high,'{disp32} jg test_index',
                      'test edi,edi','{disp32} je finish');
                    const up=values[0]-1n, down=1n-values[1];
                    const steps=9994n/BigInt(minimum);
                    const span=steps*values[0]-steps*values[1];
                    if (rotation && !order && up>0n && down>0n &&
                        BigInt.asIntN(32,span)===span && span+down<=0xffffffffn) {
                      code.splice(code.indexOf('test_index: cmp r8d,edi'),0,
                        'imul eax,edi,'+values[0],'add eax,esi','cmp eax,edi',
                        '{disp32} jl upper_result',
                        'imul ecx,edi,'+values[1],'add ecx,esi','cmp ecx,edi',
                        '{disp32} jge lower_result',
                        'sub eax,edi','mov ecx,'+down,'add eax,ecx','sub edi,ecx',
                        'mov ecx,'+(up+down),'xor edx,edx','div ecx','lea eax,[rdi+rdx]',
                        'upper_result: cdqe','ret','lower_result: movsxd rax,ecx','ret');
                    } else code.splice(code.indexOf('test_index: cmp r8d,edi'),0,'bounded:',
                      order ? 'cmp r8d,esi' : 'cmp esi,r8d',
                      '{disp32} lea eax,'+address(values[0]),
                      '{disp32} lea esi,'+address(values[1]),
                      'cmovl esi,eax','inc r8d','cmp r8d,edi','{disp32} jb bounded',
                      'movsxd rax,esi','ret');
                  }
                }
                code.push(order ? 'cmp r8d,esi' : 'cmp esi,r8d',
                  'mov eax,'+values[0],'mov ecx,'+values[1],'cmovge eax,ecx',
                  base ? 'add eax,r8d' : 'add eax,esi','{disp32} jo step_overflow');
                return true;
              }
            }
          }
          const label = ++id;
          if (!render(a[0][3][0]) || !render(a[0][3][1],'ecx')) return false;
          code.push('cmp eax,ecx','{disp32} jge else'+label);
          if (!render(a[1])) return false;
          code.push('{disp32} jmp end'+label,'else'+label+':');
          if (!render(a[2])) return false;
          code.push('end'+label+':');
          return true;
        }
        if (!['add','sub','mul','div'].includes(op) || !render(a[0])) return false;
        if (op === 'div') {
          const divisor=a[1][2];
          if (!leaf(a[1]) || a[1][0] !== 'const' || divisor <= 0) return false;
          let shift=0;
          while (2**shift < divisor) shift++;
          if (2**shift === divisor) {
            if (shift) code.push('test eax,eax','lea ecx,[rax+'+(divisor-1)+']',
              'cmovs eax,ecx','sar eax,'+shift);
          } else code.push('mov ecx,'+divisor,'cdq','idiv ecx');
        } else {
          if (!render(a[1],'ecx')) return false;
          code.push((op==='mul'?'imul':op)+' eax,ecx','{disp32} jo step_overflow');
        }
        return true;
      }
      // Compute min/max visits separately from instruction selection.
      function visits(n,choose) {
        const args=n[3];
        if (n[0]==='if') return 1+visits(args[0],choose)+
          choose(visits(args[1],choose),visits(args[2],choose));
        return 1+args.reduce((sum,arg)=>sum+visits(arg,choose),0);
      }
      const minimum=visits(step,Math.min);
      if (minimum>3 && minimum===visits(step,Math.max) && render(step)) {
        out.splice(2,0,'cmp '+(order?'esi':'edi')+','+Math.trunc(9994/minimum),
          '{disp32} ja generic',...code,'mov esi,eax','inc r8d','{disp32} jmp test_index',
          'finish: movsxd rax,esi','ret','step_overflow: mov eax,2147483648','ret','generic:');
      }
    }
    emit('sub r11d,3','push rdi','push rsi','call F'+entry);
    ir = ir.slice(0,-1);
  } else emit('call F'+(ir.length-1));
  emit('cdqe',
    '{disp32} jmp done',
    'overflow: mov eax,2147483648','{disp32} jmp done',
    'division: mov eax,2147483649','{disp32} jmp done',
    'limit: mov eax,2147483650','{disp32} jmp done',
    'done: mov rsp,r12','add rsp,8','pop r12','pop rbp','ret');
  let serial = 0;
  function visit([op,,value,children],arity) {
    const id = serial++, next = 'N'+id, end = 'E'+id;
    if (metered) emit('dec r11d','{disp32} js limit');
    if (op === 'const') return emit('mov eax,'+value);
    if (op === 'param') return emit('{disp32} mov eax,[rbp+'+((arity+1-value)*8)+']');
    if (op === 'if') {
      visit(children[0],arity);
      emit('test eax,eax','{disp32} je '+next);
      visit(children[1],arity);
      emit('{disp32} jmp '+end,next+':');
      visit(children[2],arity);
      return emit(end+':');
    }
    if (shifts && !metered && op==='div' && children[1][0]==='const') {
      const divisor=children[1][2];
      for(let bits=0;bits<=30;bits++) {
        if (2**bits!==divisor) continue;
        visit(children[0],arity);
        if (bits) emit('test eax,eax','lea ecx,[rax+'+(divisor-1)+']',
          'cmovs eax,ecx','sar eax,'+bits);
        return;
      }
    }
    for (const child of children) {
      visit(child,arity);
      emit('push rax');
    }
    switch (op) {
      // Explicit imm32 form even when a shorter stack adjustment fits.
      case 'call': return emit('call F'+value,'.byte 0x48,0x81,0xc4','.long '+children.length*8);
      case 'repeat': {
        emit('cmp DWORD PTR [rsp+8],10000','{disp32} ja limit');
        const body = ir[value][2];
        if (body[0] === 'add' && body[3].every(x => x[0] === 'param')) {
          const indices = body[3].map(x => x[2]).join('');
          emit('pop rax','pop rdx','xor ecx,ecx');
          if (indices === '01' || indices === '10') {
            emit('lea r8d,[rdx+rdx*2]','cmp r11d,r8d','{disp32} jb '+next,
              'lea r9d,[rdx-1]','imul r9d,edx','shr r9d,1','add r9d,eax',
              '{disp32} jo '+next,'sub r11d,r8d','mov eax,r9d','{disp32} jmp '+end);
          }
          emit(next+':','cmp ecx,edx',
            '{disp32} je '+end,'sub r11d,3','{disp32} js limit');
          if (indices === '11') emit('mov eax,ecx');
          return emit(indices === '00' ? 'add eax,eax' : 'add eax,ecx',
            '{disp32} jo overflow','inc ecx','{disp32} jmp '+next,end+':');
        }
        return emit(
        'push 0',next+':','mov eax,[rsp]','cmp eax,[rsp+16]','{disp32} je '+end,
        'call F'+value,'mov [rsp+8],eax','inc DWORD PTR [rsp]','{disp32} jmp '+next,
        end+':','pop rcx','pop rax','pop rcx');
      }
      case 'not': return emit('pop rax','xor eax,1');
      case 'div': return emit('pop rcx','pop rax','test ecx,ecx','{disp32} je division',
        'cmp ecx,-1','{disp32} jne '+next,'cmp eax,-2147483648','{disp32} je overflow',
        next+':','cdq','idiv ecx');
      case 'lt': case 'eq': return emit('pop rcx','pop rax','cmp eax,ecx',
        op === 'lt' ? 'setl al' : 'sete al','movzx eax,al');
      case 'mul': case 'add': case 'sub': return emit('pop rcx','pop rax',
        (op === 'mul' ? 'imul' : op)+' eax,ecx','{disp32} jo overflow');
      default: throw new Error('Unknown operation');
    }
  }
  ir.forEach(([params,,body],i) => {
    emit('F'+i+':','push rbp','mov rbp,rsp');
    visit(body,params.length);
    emit('pop rbp','ret');
  });
  return out.join('\n')+'\n';
}

module.exports = { assembly };
