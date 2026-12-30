'use strict';
// Test only. Compute full tree sizes bottom-up, then emit GNU assembly
// using an explicit stack of operand names and lexical environments.
const assert=require('node:assert/strict');
module.exports=function reference(ir,branches=false,terminal=false,expected=new Map()) {
  const sizes=[];
  function size([op,,id,args]) {
    if(op==='repeat') {
      const n=args[0];
      if(!terminal || n[0]!=='const' || !(n[2]<0 || n[2]>10000)) return 10001n;
      return 1n+size(n)+size(args[1]);
    }
    return args.reduce((n,t)=>n+size(t),op==='call'?1n+sizes[id]:1n);
  }
  for(const f of ir) sizes.push(size(f[2]));
  if(ir.length<3 || sizes.at(-1)>1024n) return null;
  const tables=[],stack=[],lines=['.intel_syntax noprefix','.text'];
  const emit=(...x)=>lines.push(...x);
  let peak=0,serial=0;
  function save() {
    const n=stack.length;
    const name=n<4?'r'+(8+n)+'d':'DWORD PTR [rsp-'+((n-3)*4)+']';
    stack.push(name);
    peak=Math.max(peak,stack.length);
    emit('mov '+name+',eax');
    return name;
  }
  function render([op,,id,args],env) {
    const n=++serial;
    const recurse=t=>render(t,env);
    switch(op) {
      case 'param': return emit('mov eax,'+env[id]);
      case 'const': return emit('mov eax,'+id);
      case 'if':
        if(expected.has(args)) {
          const {param,first,values}=expected.get(args);
          const count=values.length-1;
          emit('mov eax,'+env[param]);
          if(first) emit('sub eax,'+first);
          emit('cmp eax,'+count,'mov ecx,'+count,'cmovae eax,ecx',
            'lea rcx,[rip+data'+n+']','mov eax,[rcx+rax*4]');
          tables.push('data'+n+': .long '+values.join(','));
          return;
        }
        recurse(args[0]);
        if(branches && ['eq','lt'].includes(args[0][0])) {
          // Independent peephole over the original symbolic listing.
          const set=args[0][0]==='eq'?'sete al':'setl al';
          assert.deepEqual(lines.slice(-3),['cmp eax,ecx',set,'movzx eax,al']);
          lines.splice(-2,2);
          emit('{disp32} '+(set==='sete al'?'jne':'jge')+' no'+n);
        } else emit('test eax,eax','{disp32} je no'+n);
        recurse(args[1]);emit('{disp32} jmp end'+n,'no'+n+':');
        recurse(args[2]);return emit('end'+n+':');
      case 'call': {
        const names=args.map(t=>{recurse(t);return save();});
        render(ir[id][2],names);
        for(const name of names.reverse()) assert.equal(stack.pop(),name);
        return;
      }
      case 'repeat':
        recurse(args[0]); recurse(args[1]);
        return emit('mov eax,2147483650','ret');
      case 'not': recurse(args[0]);return emit('xor eax,1');
    }
    recurse(args[0]);
    if(op==='div' && args[1][0]==='const') {
      for(let k=0;k<=30;k++) if(args[1][2]===2**k) {
        if(k) emit('test eax,eax','lea ecx,[rax+'+(2**k-1)+']','cmovs eax,ecx','sar eax,'+k);
        return;
      }
    }
    save();recurse(args[1]);emit('mov ecx,eax','mov eax,'+stack.pop());
    if(op==='div') return emit('test ecx,ecx','{disp32} je division','cmp ecx,-1',
      '{disp32} jne safe'+n,'cmp eax,-2147483648','{disp32} je overflow','safe'+n+':','cdq','idiv ecx');
    if(op==='lt'||op==='eq') return emit('cmp eax,ecx',op==='lt'?'setl al':'sete al','movzx eax,al');
    emit((op==='mul'?'imul':op)+' eax,ecx','{disp32} jo overflow');
  }
  render(ir.at(-2)[2],['edi','esi']);
  assert.equal(stack.length,0);
  if(peak>20) return null;
  emit('cdqe','ret','overflow: mov eax,2147483648','ret','division: mov eax,2147483649','ret');
  lines.push(...tables);
  return lines.join('\n')+'\n';
};
