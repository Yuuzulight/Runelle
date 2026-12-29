'use strict';

// Hand-written GNU as reference for #83. No IR traversal or encoder input.
// Offsets below RSP: n=4 count=8 ok=12 i=16 lo/x=20 hi=24.
const tick = 'cmp edx,10000; {disp32} jae limit; inc edx; ';
const save = n=>'mov [rsp-'+n+'],eax; ';
const param = n=>tick+'mov eax,[rsp-'+n+']; ';
const literal = n=>tick+'mov eax,'+n+'; ';
function binary(left,slot,right,operation) {
  return tick+left+save(slot)+right+'mov ecx,[rsp-'+slot+']; '+operation;
}
const arithmetic = op=>op+' ecx,eax; {disp32} jo overflow; mov eax,ecx; ';
const compare = op=>'cmp ecx,eax; set'+op+' al; movzx eax,al; ';
function choose(name,condition,yes,no) {
  return tick+condition+'test eax,eax; {disp32} je no_'+name+'; '+
    yes+'{disp32} jmp end_'+name+'; no_'+name+': '+no+'end_'+name+': ';
}
function read(index) {
  return tick+tick+index+'test eax,eax; {disp32} js bounds; '+
    'cmp eax,[rdi+4]; {disp32} jge bounds; movzx eax,BYTE PTR [rdi+rax+8]; inc r8d; ';
}
const twice = slot=>binary(param(16),slot,literal(2),arithmetic('imul'));
const low = read(twice(20));
const high = read(binary(twice(24),24,literal(1),arithmetic('add')));
const unsigned = binary(param(20),28,
  binary(param(24),32,literal(256),arithmetic('imul')),arithmetic('add'));
const decode = tick+low+save(20)+high+save(24)+
  choose('sign',binary(param(24),28,literal(128),compare('l')),unsigned,
    binary(unsigned,28,literal(65536),arithmetic('sub')));
const near = tick+decode+save(20)+
  choose('near',binary(param(20),24,literal(-1),compare('l')),literal(0),
    binary(param(20),24,literal(2),compare('l')));
const step = choose('step',param(12),near,literal(0));
const half = binary(param(4),8,literal(2),'shr ecx,1; mov eax,ecx; ');
const repeat = tick+half+save(8)+literal(1)+save(12)+
  'mov eax,0; mov [rsp-16],eax; again: mov eax,[rsp-16]; cmp eax,[rsp-8]; '+
  '{disp32} jge finish; '+step+save(12)+
  'inc DWORD PTR [rsp-16]; {disp32} jmp again; finish: mov eax,[rsp-12]; ';
const even = binary(binary(half,8,literal(2),arithmetic('imul')),8,param(4),compare('e'));
const silent = tick+tick+tick+'mov eax,[rdi+4]; '+save(4)+
  choose('empty',binary(param(4),8,literal(0),compare('e')),literal(0),
    choose('even',even,repeat,literal(0)));

module.exports = `.intel_syntax noprefix
.text
xor edx,edx
xor r8d,r8d
${silent}
done: shl r8,32
or rdx,r8
ret
bounds: mov eax,2147483651
{disp32} jmp done
overflow: mov eax,2147483648
{disp32} jmp done
limit: mov eax,2147483650
{disp32} jmp done
`;
