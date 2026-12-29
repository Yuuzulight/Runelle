'use strict';

// Independent source AST to GNU as. No schedule, IR, encoder or branch patcher.
// The allocation variant consumes the checked assignment as a constraint.
const {parseScalarBytesV1}=require('../../runelle/pure');
function reference(source,conditional=false,repeat=false,allocation=null,certificate=null) {
  const {root}=parseScalarBytesV1(source);
  const [, ,ceiling,,sites]=certificate?JSON.parse(certificate):[,,null,,[]];
  const omit=new Map(sites);
  const lines=['.intel_syntax noprefix','.text','sub rsp,1024','xor r8d,r8d'];
  const emit=(...xs)=>lines.push(...xs);
  let visits=0, offset=128;
  const exhausted=Symbol();
  const assignments=allocation && JSON.parse(allocation)[2];
  let serial=0,used=0;
  function store(id) {
    if (assignments) {
      const [key,where]=assignments[used++];
      if (key!==id) throw Error('Source allocation mismatch');
      const target=typeof where==='string'?where:'DWORD PTR [rsp+'+(128+where*4)+']';
      emit('mov '+target+',eax');
      return target;
    }
    if (offset+4>1024) throw Error('Reference stack limit');
    const home='DWORD PTR [rsp+'+offset+']';
    emit('mov '+home+',eax');
    offset+=4;
    return home;
  }
  let branch=0;
  if (conditional) emit('xor r9d,r9d');
  function charge() {
    if (conditional && visits) {
      emit('add r9d,'+visits);
      if (ceiling===null || ceiling>10000) emit('cmp r9d,10000','{disp32} ja exhausted');
      visits=0;
    }
  }
  function walk(n,args) {
    const owner=serial++;
    if (++visits>10000 && !conditional) throw exhausted;
    if (n.kind==='param') return args[n.index];
    if (n.kind==='const') return String(Number(n.value));
    if (n.kind==='input') return null;
    if (conditional && n.kind==='if') {
      const id=branch++;
      const pred=walk(n.args[0],args);
      charge();
      emit('mov eax,'+pred,'test eax,eax','{disp32} je no'+id);
      const yes=walk(n.args[1],args);
      charge();
      emit('mov eax,'+yes,'{disp32} jmp end'+id,'no'+id+':');
      const no=walk(n.args[2],args);
      charge();
      emit('mov eax,'+no,'end'+id+':');
      return store(owner);
    }
    const inputs=n.args.map(a=>walk(a,args));
    if (n.kind==='call') return walk(n.fn.body,inputs);
    const [a,b]=inputs;
    charge();
    if (repeat && n.kind==='repeat') {
      const id=branch++;
      emit('mov eax,'+a,'mov ecx,'+b,'cmp eax,10000','{disp32} ja limit');
      const total=store('n'+owner);
      emit('mov eax,ecx');
      const acc=store(-2*owner-1);
      emit('xor eax,eax');
      const index=store(-2*owner-2);
      emit('test'+id+': cmp eax,'+total,'{disp32} jae exit'+id);
      const value=walk(n.fn.body,[acc,index]);
      charge();
      emit('mov eax,'+value,'mov '+acc+',eax','mov eax,'+index,'inc eax',
        'mov '+index+',eax','{disp32} jmp test'+id,'exit'+id+': mov eax,'+acc);
      return store(owner);
    }
    const fuel=conditional?'':'mov r9d,'+visits;
    if (n.kind==='length') emit('mov eax,[rdi+4]');
    else if (n.kind==='byte') {
      emit('mov eax,'+b,fuel);
      if (omit.get(owner)!=='byte') emit('cmp eax,[rdi+4]','{disp32} jae bounds');
      emit('movzx eax,BYTE PTR [rdi+rax+8]','inc r8d');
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
          emit(fuel,(n.kind==='mul'?'imul':n.kind)+' eax,ecx');
          if (omit.get(owner)!==n.kind) emit('{disp32} jo overflow');
          break;
        default: throw Error('Unsupported reference');
      }
    }
    return store(owner);
  }
  try {
    const result=walk(root,[]);
    charge();
    emit('mov eax,'+result,conditional?'':'mov r9d,'+visits,'cdqe');
  } catch (e) {
    if (e!==exhausted) throw e;
    emit('mov r9d,10000','{disp32} jmp limit');
  }
  emit('done: mov edx,r9d','shl r8,32','or rdx,r8','add rsp,1024','ret',
    'overflow: mov eax,2147483648','{disp32} jmp done',
    'division: mov eax,2147483649','{disp32} jmp done',
    'limit: mov eax,2147483650','{disp32} jmp done',
    'bounds: mov eax,2147483651','{disp32} jmp done');
  if (conditional) emit('exhausted: mov r9d,10000','{disp32} jmp limit');
  if (assignments && used!==assignments.length) throw Error('Unused assignments');
  return lines.join('\n')+'\n';
}
module.exports={reference};
