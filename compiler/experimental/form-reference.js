'use strict';
const {parse}=require('../../runelle/pure');

// Independent traversal of parser nodes. No Forms1 layout or encoder imports.
module.exports=function reference(source) {
  const p=parse(source),out=['.intel_syntax noprefix','.text'];
  const emit=(...lines)=>out.push(...lines);
  // Resolve checked parser objects directly, including concrete bodies
  // created by specialize(). Never use the encoder's instance table.
  // Rank unconstrained instances by their owning declaration. A bound
  // instance follows its comparator, even for late grants. Stable sorting
  // preserves declaration and first-use order for equal ranks.
  const ranked=[];
  for (const [i,f] of Array.from(p.functions.values()).entries()) {
    if (!f.generic) ranked.push([2*i,f]);
    else for (const instance of f.instances.values()) {
      const rank=f.trait?2*instance.body.args[0].fn.index+1:2*i;
      ranked.push([rank,instance]);
    }
  }
  const routines=ranked.sort((a,b)=>a[0]-b[0]).map(row=>row[1]);
  routines.push({body:p.root,types:[]});
  emit('push rbp','push r12','sub rsp,8','mov r12,rsp','xor r10d,r10d',
    'call F'+(routines.length-1),'movd eax,xmm0','cdqe','{disp32} jmp done',
    'overflow: mov eax,2147483648','{disp32} jmp done',
    'division: mov eax,2147483649','{disp32} jmp done',
    'limit: mov eax,2147483650','{disp32} jmp done',
    'done: mov edx,r10d','mov rsp,r12','add rsp,8','pop r12','pop rbp','ret');
  let serial=0;
  for (const [id,fn] of routines.entries()) {
    emit('F'+id+':','push rbp','mov rbp,rsp');
    let depth=0;
    function save() {
      depth++;
      emit('sub rsp,16','movdqa [rsp],xmm0');
    }
    function release() {
      if (--depth<0) throw Error('Stack underflow');
      emit('add rsp,16');
    }
    function tree(n) {
      const before=depth;
      expr(n);
      if (depth!==before) throw Error('Unbalanced child');
    }
    function expr(n) {
      const a='A'+serial,b='B'+serial++;
      emit('cmp r10d,edi','{disp32} jae limit','inc r10d');
      switch (n.kind) {
        case 'param':
          return emit('{disp32} movdqa xmm0,[rbp+'+(fn.types.length-n.index)*16+']');
        case 'const': return emit('mov eax,'+n.value,'movd xmm0,eax');
        case 'construct':
          emit('pxor xmm0,xmm0'); save();
          for (const [i,arg] of n.args.entries()) {
            if (i>=4) throw Error('Field bound');
            tree(arg);
            emit('movd eax,xmm0','{disp32} mov [rsp+'+i*4+'],eax');
          }
          emit('movdqa xmm0,[rsp]'); return release();
        case 'field':
          tree(n.args[0]);
          return emit('pshufd xmm0,xmm0,'+n.index,'movd eax,xmm0','movd xmm0,eax');
        case 'call':
          for (const arg of n.args) { tree(arg); save(); }
          if (routines.indexOf(n.fn)<0 || routines.indexOf(n.fn)>=id)
            throw Error('Unbound or recursive reference');
          emit('call F'+routines.indexOf(n.fn));
          for (const arg of n.args) release();
          return;
        case 'if':
          tree(n.args[0]);
          emit('movd eax,xmm0','test eax,eax','{disp32} jz '+a);
          tree(n.args[1]); emit('{disp32} jmp '+b,a+':');
          tree(n.args[2]); return emit(b+':');
        case 'not':
          tree(n.args[0]); return emit('movd eax,xmm0','xor eax,1','movd xmm0,eax');
      }
      tree(n.args[0]); save(); tree(n.args[1]);
      emit('movd ecx,xmm0','mov eax,[rsp]'); release();
      switch (n.kind) {
        case 'div':
          emit('test ecx,ecx','{disp32} jz division','cmp ecx,-1','{disp32} jne '+a,
            'cmp eax,-2147483648','{disp32} je overflow',a+':','cdq','idiv ecx');
          break;
        case 'lt': case 'eq':
          emit('cmp eax,ecx',n.kind==='lt'?'setl al':'sete al','movzx eax,al');
          break;
        case 'mul': case 'sub': case 'add':
          emit((n.kind==='mul'?'imul':n.kind)+' eax,ecx','{disp32} jo overflow');
          break;
        default: throw Error('Unsupported reference node');
      }
      emit('movd xmm0,eax');
    }
    tree(fn.body);
    emit('pop rbp','ret');
  }
  return out.join('\n')+'\n';
};
