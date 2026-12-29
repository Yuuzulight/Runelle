'use strict';

// Independent GNU as reference from the checked source AST, without IR,
// register encoder or branch patcher. Used only on trusted test programs.
const {parseScalarBytesV1} = require('../../runelle/pure');
function reference(source,group=true) {
  const {root} = parseScalarBytesV1(source);
  const lines = ['.intel_syntax noprefix','.text','xor edx,edx','xor r8d,r8d'];
  let next=0, divides=false;
  let ticks=0;
  function settle() {
    if (ticks) lines.push('add edx,'+ticks,'cmp edx,10000','{disp32} ja exhausted');
    ticks=0;
  }
  const spill = offset=>'DWORD PTR [rsp-'+offset+']';
  function walk(node,env,offset) {
    const {kind,args} = node;
    if (group) {
      ticks++;
      if (ticks===10001) settle();
    } else lines.push('cmp edx,10000','{disp32} jae limit','inc edx');
    if (kind==='const') return lines.push('mov eax,'+node.value);
    if (kind==='param') return lines.push('mov eax,'+env[node.index]);
    if (kind==='input') return;
    if (kind==='call') {
      const params=[];
      for (const arg of args) {
        walk(arg,env,offset);
        params.push(spill(offset));
        lines.push('mov '+spill(offset)+',eax');
        offset+=4;
      }
      return walk(node.fn.body,params,offset);
    }
    walk(args[0],env,offset);
    if (kind==='repeat') {
      const n=next++;
      const count=spill(offset), acc=spill(offset+4), index=spill(offset+8);
      lines.push('mov '+count+',eax');
      walk(args[1],env,offset+4);
      lines.push('mov '+acc+',eax'); settle();
      lines.push('cmp '+count+',10000','{disp32} ja limit',
        'mov eax,0','mov '+index+',eax','loop'+n+': mov eax,'+index,
        'cmp eax,'+count,'{disp32} jge finish'+n);
      walk(node.fn.body,[acc,index],offset+12); settle();
      return lines.push('mov '+acc+',eax','inc '+index,'{disp32} jmp loop'+n,
        'finish'+n+': mov eax,'+acc);
    }
    if (kind==='length') return lines.push('mov eax,[rdi+4]');
    if (kind==='byte') {
      walk(args[1],env,offset);
      settle();
      return lines.push('test eax,eax','{disp32} js bounds','cmp eax,[rdi+4]',
        '{disp32} jge bounds','movzx eax,BYTE PTR [rdi+rax+8]','inc r8d');
    }
    if (kind==='if') {
      const n=next++;
      settle();
      lines.push('test eax,eax','{disp32} je no'+n);
      walk(args[1],env,offset);
      settle();
      lines.push('{disp32} jmp end'+n,'no'+n+':');
      walk(args[2],env,offset);
      settle();
      return lines.push('end'+n+':');
    }
    lines.push('mov '+spill(offset)+',eax');
    walk(args[1],env,offset+4);
    settle();
    lines.push('mov ecx,'+spill(offset));
    if (kind==='eq'||kind==='lt')
      return lines.push('cmp ecx,eax',kind==='lt'?'setl al':'sete al','movzx eax,al');
    if (kind==='div') {
      divides=true;
      const ok='divide'+next++;
      return lines.push('xchg eax,ecx','test ecx,ecx','{disp32} je division',
        'cmp eax,-2147483648','{disp32} jne '+ok,'cmp ecx,-1','{disp32} je overflow',
        ok+': mov r9d,edx','cdq','idiv ecx','mov edx,r9d');
    }
    const op = {add:'add',sub:'sub',mul:'imul'}[kind];
    if (!op) throw Error('Unexpected reference operation');
    lines.push(op+' ecx,eax','{disp32} jo overflow','mov eax,ecx');
  }
  walk(root,[],4); settle();
  lines.push('cdqe','done: shl r8,32','or rdx,r8','ret',
    'bounds: mov eax,2147483651','{disp32} jmp done',
    'overflow: mov eax,2147483648','{disp32} jmp done',
    'limit: mov eax,2147483650','{disp32} jmp done');
  if (divides) lines.push('division: mov eax,2147483649','{disp32} jmp done');
  if (group) lines.push('exhausted: mov edx,10000','{disp32} jmp limit');
  return lines.join('\n')+'\n';
}
module.exports = {reference};
