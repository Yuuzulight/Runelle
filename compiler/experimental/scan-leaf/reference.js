'use strict';
// Independent GNU as encoding of the private instruction list.
module.exports=function listing(ops,regs) {
  const lines=['.text','subq $3072,%rsp','xorl %edx,%edx','cmpl $256,3080(%rsp)'];
  const push=(...s)=>lines.push(...s);
  const j=(kind,k)=>push('{disp32} j'+kind+' .L'+k);
  j('a','size');
  for(const [op,a,b,target,kind] of ops) {
    const reg=regs?.get(a);
    const m=reg===undefined?a+'(%rsp)':({1:'%ecx',6:'%esi',7:'%edi'}[reg]??'%r'+reg+'d');
    const wide=reg===undefined?'{disp32} ':'';
    switch(op) {
      case 'immBranch':push('cmpl $'+b+','+m);j(kind,target);break;
      case 'branch': {
        const rhs=regs.get(b);
        const operand=({1:'%ecx',6:'%esi',7:'%edi'}[rhs]??'%r'+rhs+'d');
        push('cmpl '+operand+','+m);
        j(kind==='eq'?'ne':'ge',target);break;
      }
      case 'mapByte':
        push('leaq .Ldata(%rip),%r11','movzwl (%r11,%rax,2),%eax','movl %eax,%r11d',
          'shrl $8,%r11d','addl %r11d,%edx','movsbl %al,%eax');break;
      case 'lookup':
        push('leaq .Ldata(%rip),%r11','movzbl (%r11,%rax),%eax','movl %eax,%r11d',
          'shrl %r11d','addl %r11d,%edx','andl $1,%eax');break;
      case 'reserve':push('cmpl $'+(10000-a)+',%edx');j('a',b??'slow');break;
      case 'visits':push('addl $'+a+',%edx');break;
      case 'charge':push('cmpl $10000,%edx');j('ae','limit');push('incl %edx');break;
      case 'imm':push('movl $'+a+',%eax');break;
      case 'load':push(wide+'movl '+m+',%eax');break;
      case 'store':push(wide+'movl %eax,'+m);break;
      case 'length':push('movl 3080(%rsp),%eax');break;
      case 'boundedRead':push('movzbl 3084(%rsp,%rax),%eax');break;
      case 'read':push('cmpl 3080(%rsp),%eax');j('ae','bounds');push('movzbl 3084(%rsp,%rax),%eax');break;
      case 'count':push('cmpl $10000,%eax');j('a','limit');break;
      case 'finished':push(wide+'cmpl '+m+',%eax');j('ae',b);break;
      case 'inc':push(wide+'incl '+m);break;
      case 'false':push('testl %eax,%eax');j('e',a);break;
      case 'other':push('cmpl $'+a+',%eax');j('ne',b);break;
      case 'label':push('.L'+a+':');break;
      case 'jmp':j('mp',a);break;
      case 'lt':case 'eq':
        push(wide+'cmpl '+m+',%eax',(op==='lt'?'setl':'sete')+' %al','movzbl %al,%eax');break;
      case 'add':case 'sub':case 'mul':
        push(wide+(op==='mul'?'imul':op)+'l '+m+',%eax');j('o','overflow');break;
      default:throw Error(op);
    }
  }
  push('movslq %eax,%rax');j('mp','exit');
  for(const [k,v] of Object.entries({overflow:2147483648,limit:2147483649,bounds:2147483650,size:2147483651,tag:2147483652})) {
    push('.L'+k+':','movl $'+v+',%eax');j('mp','exit');
  }
  push('.Lexit:','addq $3072,%rsp','ret','');
  for(const [op,t] of ops) if(op==='lookup') push('.Ldata:', '.byte '+t.join(','),'');
  for(const [op,t] of ops) if(op==='mapByte') push('.Ldata:', '.short '+t.join(','),'');
  return lines.join('\n');
};
