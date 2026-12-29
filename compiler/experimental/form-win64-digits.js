'use strict';
const assert=require('node:assert/strict');
const {entry}=require('./form-input-cases');
const {encode}=require('./form-input');
const source=entry('repeat(length(input()),Batch(0,Samples()),readNext).items.filter(digit).map(Values,value).size()');
const mix=Buffer.from([47,48,57,58,0,255,65,49,128,50,9,51,52,53,54,55]);
const digits=[
  ...Array.from({length:17},(_,i)=>mix.subarray(0,i)),
  Buffer.from('9071826354453627'),Buffer.from('9...1/2!30'),Buffer.alloc(16,0xff),
  Buffer.alloc(16,47),Buffer.alloc(16,48),Buffer.alloc(16,57),Buffer.alloc(16,58),
  Buffer.alloc(17,47),Buffer.from(Array.from({length:256},(_,i)=>255-i))
].map(input=>({source,input,digits:true}));
const invalidDigits=[0,1,2,3,4].map(k=>{
  const invalidFrame=Buffer.from(encode(mix));
  if(k<3)invalidFrame.writeUInt32LE([2,257,0xfffffffe][k],k?4:0);
  else invalidFrame[k===3?24:263]=0xff;
  return {source,input:mix,digits:true,invalidFrame};
});
const digitBudgets=[...Array.from({length:508},(_,i)=>i),9999,10000]
  .flatMap(n=>[BigInt(n),0xabcdefff00000000n+BigInt(n)]);

function digitReference(combine=false){
  const charge=n=>['add DWORD PTR [rsp+8],'+n,'cmp ecx,DWORD PTR [rsp+8]','jb short no_fuel'];
  return ['OPTION CASEMAP:NONE','PUBLIC witness','PUBLIC winend','.code','witness PROC',
    'xor eax,eax','mov r10d,20','init_slots:','dec r10d','mov DWORD PTR [r8+r10*4],eax',
    'mov DWORD PTR [r9+r10*4],eax','jne short init_slots','cmp DWORD PTR [rdx],1',
    'jne short invalid_frame','mov eax,DWORD PTR [rdx+4]','cmp eax,256','ja short invalid_frame',
    'padding_loop:','cmp eax,256','jae short check_count','cmp BYTE PTR [rdx+rax*1+8],0',
    'jne short invalid_frame','inc eax','jmp short padding_loop','invalid_frame:',
    'mov eax,0FFFFFFFFh','ret','check_count:','cmp DWORD PTR [rdx+4],16','jbe short read_block',
    combine?'cmp ecx,235':'cmp ecx,231','jb short no_fuel',combine?'mov eax,500EBh':'mov eax,500E7h','shl rax,32','ret','read_block:',
    'imul eax,DWORD PTR [rdx+4],13',combine?'add eax,14':'add eax,10','mov DWORD PTR [rsp+8],eax',
    'cmp ecx,DWORD PTR [rsp+8]','jae short filter_loop','no_fuel:','mov eax,30000h',
    'add eax,ecx','shl rax,32','ret','filter_loop:','cmp r10d,DWORD PTR [rdx+4]',
    'jae short filter_done',...charge(12),'movzx eax,BYTE PTR [rdx+r10*1+8]',
    'cmp eax,48','jb short advance_input',...charge(2),'cmp eax,58','jae short advance_input',
    'mov r11d,DWORD PTR [r9]','mov DWORD PTR [r9+r11*4+4],eax','inc DWORD PTR [r9]',
    'advance_input:','inc r10d','jmp short filter_loop','filter_done:','mov r10d,0',
    'map_loop:','cmp r10d,DWORD PTR [r9]','jae short result_ready',...charge(4),
    'mov eax,DWORD PTR [r9+r10*4+4]','sub eax,48','mov DWORD PTR [r8+r10*4+4],eax',
    'inc r10d','mov DWORD PTR [r8],r10d','jmp short map_loop','result_ready:',
    'mov DWORD PTR [rsp+16],r10d','mov eax,DWORD PTR [rsp+8]','mov DWORD PTR [rsp+20],eax',
    'mov rax,QWORD PTR [rsp+16]','ret','witness ENDP','winend LABEL BYTE','END',''].join('\n');
}

// Observe both detached prefixes, including padding, at each visit boundary.
function digitRecord({input,invalidFrame},budget){
  const record=Buffer.alloc(168);
  if(invalidFrame){record.writeUInt32LE(0xffffffff);return record;}
  let spent=0;
  function visit(n){while(n--){if(spent===budget)throw 3;spent++;}}
  try{
    visit(5);visit(2);visit(3); // size/map/filter/field/repeat, length/input, seed
    const raw=[],kept=[];
    for(const code of input){
      visit(5);visit(8);
      if(raw.length===16)throw 5;
      raw.push(code);
    }
    for(const code of raw){
      visit(3);visit(4);visit(4); // digit, isDigit, if and lower comparison
      if(code<48){visit(1);continue;}
      visit(3);
      if(code<58){
        record.writeUInt32LE(code,92+4*kept.length);
        record.writeUInt32LE(kept.push(code),88);
      }
    }
    for(const [i,code] of kept.entries()){
      visit(4);
      record.writeInt32LE(code-48,12+4*i);
      record.writeUInt32LE(i+1,8);
    }
    record.writeUInt32LE(kept.length);
  }catch(tag){
    if(tag!==3&&tag!==5)throw tag;
    record.writeUInt16LE(tag,6);
  }
  record.writeUInt16LE(spent,4);
  return record;
}
function checkDigits(f,record,budget,model){
  assert.deepEqual(record,digitRecord(f,budget));
  if(f.invalidFrame)return;
  const tag=record.readUInt16LE(6),spent=record.readUInt16LE(4);
  const fault=({3:'Limit',5:'Capacity'})[tag];
  assert.deepEqual(tag?{fault,spent}:{value:record.readUInt32LE(),spent},model(budget));
}
module.exports={digits,invalidDigits,digitBudgets,digitReference,digitRecord,checkDigits};
