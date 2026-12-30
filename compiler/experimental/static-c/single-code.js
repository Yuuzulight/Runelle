'use strict';
const assert=require('node:assert/strict');
const {rows}=require('./pair-data');
const {symbol}=require('./pair-caller');
const {check}=require('./pair');

// All distinct DivParts values in the closed profile, in unsigned order.
// The same dictionary is used for every input. No quotient is recomputed
// to choose an exit value. Zero is reserved for an unrepresentable record.
const words=Object.freeze([
  0x0000000000000000n,0x000000007fffffffn,0x0000000080000000n,
  0x0000000100000029n,0x00000001ffffffd7n,0x00007fff00000000n,
  0x0000800100000000n,0x0000ffff00000029n,0x0000ffffffffffd7n,
  0x0001000000000000n,0x0002000000000000n
]);
function validRow(index) {
  assert(Number.isInteger(index) && index>=0 && index<rows.length,'Row');
}
function encode(index,word) {
  validRow(index);
  const id=words.indexOf(word);
  if(id<0) return 0;
  const tag=(index<<4)|id;
  return 0x53430000|(tag<<8)|(tag^255);
}
function decode(index,status) {
  validRow(index);
  assert(Number.isInteger(status) && status>=0 && status<=0xffffffff,'Carrier');
  const id=(status>>>8)&15;
  assert(id<words.length && status===encode(index,words[id]),'Carrier');
  return words[id];
}
function accept(index,status) {
  const word=decode(index,status);
  return check(...rows[index],word);
}
function caller(index) {
  validRow(index);
  const [x,y]=rows[index];
  const out=['.intel_syntax noprefix','.text','.globl single','.seh_proc single','single:',
    'sub rsp,40','.seh_stackalloc 40','.seh_endprologue','mov ecx,'+x,'mov edx,'+y,
    'call '+symbol,'xor ecx,ecx'];
  // RAX stays untouched from the single CALL through the last 64-bit CMP.
  for(const word of words) out.push('movabs r10,0x'+word.toString(16),
    'mov edx,'+encode(index,word),'cmp rax,r10','cmove ecx,edx');
  out.push('mov eax,ecx','add rsp,40','ret','.seh_endproc');
  return out.join('\n')+'\n';
}
module.exports={words,encode,decode,accept,caller};
