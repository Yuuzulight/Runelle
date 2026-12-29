'use strict';

// Independent source AST to GNU as. No plan, IR, encoder or allocation tables.
const {parseScalarBytesV1}=require('../../runelle/pure');
function reference(source) {
  const {root}=parseScalarBytesV1(source);
  const lines=['.intel_syntax noprefix','.text','sub rsp,1024','xor r8d,r8d'];
  const emit=(...xs)=>lines.push(...xs);
  let visits=0, offset=128;
  const exhausted=Symbol();
  function walk(n,args) {
    if (++visits>10000) throw exhausted;
    if (n.kind==='param') return args[n.index];
    if (n.kind==='const') return String(Number(n.value));
    if (n.kind==='input') return null;
    const inputs=n.args.map(a=>walk(a,args));
    if (n.kind==='call') return walk(n.fn.body,inputs);
    const [a,b]=inputs;
    const fuel='mov r9d,'+visits;
    if (n.kind==='length') emit('mov eax,[rdi+4]');
    else if (n.kind==='byte') {
      emit('mov eax,'+b,fuel,'cmp eax,[rdi+4]','{disp32} jae bounds',
        'movzx eax,BYTE PTR [rdi+rax+8]','inc r8d');
    } else {
      emit('mov eax,'+a,'mov ecx,'+b);
      switch (n.kind) {
        case 'lt': case 'eq':
          emit('cmp eax,ecx',n.kind==='lt'?'setl al':'sete al','movzx eax,al');
          break;
        case 'div':
          emit(fuel,'test ecx,ecx','{disp32} je division','cmp eax,-2147483648',
            '{disp32} jne 1f','cmp ecx,-1','{disp32} je overflow','1: cdq','idiv ecx');
          break;
        case 'add': case 'sub': case 'mul':
          emit(fuel,(n.kind==='mul'?'imul':n.kind)+' eax,ecx','{disp32} jo overflow');
          break;
        default: throw Error('Unsupported reference');
      }
    }
    if (offset+4>1024) throw Error('Reference stack limit');
    const home='DWORD PTR [rsp+'+offset+']';
    emit('mov '+home+',eax');
    offset+=4;
    return home;
  }
  try {
    const result=walk(root,[]);
    emit('mov eax,'+result,'mov r9d,'+visits,'cdqe');
  } catch (e) {
    if (e!==exhausted) throw e;
    emit('mov r9d,10000','{disp32} jmp limit');
  }
  emit('done: mov edx,r9d','shl r8,32','or rdx,r8','add rsp,1024','ret',
    'overflow: mov eax,2147483648','{disp32} jmp done',
    'division: mov eax,2147483649','{disp32} jmp done',
    'limit: mov eax,2147483650','{disp32} jmp done',
    'bounds: mov eax,2147483651','{disp32} jmp done');
  return lines.join('\n')+'\n';
}
module.exports={reference};
