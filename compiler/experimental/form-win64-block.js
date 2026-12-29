'use strict';
const {entry}=require('./form-input-cases');
const {encode}=require('./form-input');
const {strict:assert}=require('node:assert');
function block(input,start=0,count=null){
  const n=count===null?'length(input())':count;
  const source=entry('repeat('+n+',Batch('+start+',Samples()),readNext).items.size()');
  return {source,input,start,count};
}
const sample=Buffer.from([0,255,128,9,48,65,57,46,92,13,10,49,50,51,52,53]);
const max=Buffer.from(Array.from({length:256},(_,i)=>(i*73+91)&255));
const blocks=[block(sample),block(Buffer.alloc(0)),block(Buffer.from([255])),
  block(sample.subarray(1)),block(Buffer.alloc(16,0xff)),block(Buffer.alloc(17,0)),
  block(max),block(max,240,16),block(max,255,1),block(max,255,2),block(max,256,1),
  block(sample,1),block(sample,-1),block(sample,2147483647),block(sample,-2147483648),
  block(Buffer.alloc(0),2147483647),block(sample,0,17),block(max,0,17),
  block(sample,1,0),block(sample,0,16),block(max,112,16)];
const invalidFrames=[0,1,2,3,4].map(k=>{
  const frame=Buffer.from(encode(sample));
  if(k<3)frame.writeUInt32LE([0,257,0xffffffff][k],k?4:0);
  else frame[k===3?24:263]=1;
  return {...blocks[0],invalidFrame:frame};
});
const budgets=[...Array.from({length:231},(_,i)=>i),9999,10000]
  .flatMap(n=>[BigInt(n),0xabcdefff00000000n+BigInt(n)]);

function blockReference({start,count}){
  const a=['OPTION CASEMAP:NONE','PUBLIC witness','PUBLIC winend','.code','witness PROC',
    'xor eax,eax','mov r9d,20','clear_slot:','dec r9d','mov DWORD PTR [r8+r9*4],eax',
    'jne short clear_slot','cmp DWORD PTR [rdx],1','jne short reject_frame',
    'mov r11d,DWORD PTR [rdx+4]','cmp r11d,256','ja short reject_frame',
    'mov eax,r11d','check_tail:','cmp eax,256','jae short frame_ok',
    'cmp BYTE PTR [rdx+rax*1+8],0','jne short reject_frame','inc eax','jmp short check_tail',
    'reject_frame:','mov eax,0FFFFFFFFh','ret','frame_ok:'];
  if(count!==null)a.push('mov r11d,'+count);
  a.push('mov r10d,0'+(start>>>0).toString(16)+'h','mov DWORD PTR [rsp+8],'+(count===null?8:7),
    'cmp ecx,DWORD PTR [rsp+8]','jae short next_sample','no_fuel:',
    'mov eax,30000h','add eax,ecx','shl rax,32','ret',
    'next_sample:','cmp r9d,r11d','jae short return_count',
    'add DWORD PTR [rsp+8],5','cmp ecx,DWORD PTR [rsp+8]','jb short no_fuel',
    'mov eax,r10d','add eax,1','jo short bad_position',
    'add DWORD PTR [rsp+8],8','cmp ecx,DWORD PTR [rsp+8]','jb short no_fuel',
    'cmp r10d,DWORD PTR [rdx+4]','jae short bad_read','movzx eax,BYTE PTR [rdx+r10*1+8]',
    'cmp r9d,16','jae short no_space','mov DWORD PTR [r8+r9*4+4],eax',
    'inc r9d','mov DWORD PTR [r8],r9d','inc r10d','jmp short next_sample',
    'return_count:','mov DWORD PTR [rsp+16],r9d','mov eax,DWORD PTR [rsp+8]',
    'mov DWORD PTR [rsp+20],eax','mov rax,QWORD PTR [rsp+16]','ret');
  for(const [label,n] of [['bad_position',65536],['bad_read',262144],['no_space',327680]])
    a.push(label+':','mov eax,'+n,'add eax,DWORD PTR [rsp+8]','shl rax,32','ret');
  return a.concat('witness ENDP','winend LABEL BYTE','END','').join('\n');
}

// Replay each expression visit and observe only completed pushes.
function blockRecord({input,start,count,invalidFrame},budget){
  const record=Buffer.alloc(88);
  if(invalidFrame){record.writeUInt32LE(0xffffffff);return record;}
  let spent=0;
  function visit(n){while(n--){if(spent===budget)throw 3;spent++;}}
  try{
    visit(3); // size, field, repeat
    visit(count===null?2:1);
    visit(3); // Batch, position, empty
    let pos=start;
    const n=count??input.length;
    for(let i=0;i<n;i++){
      visit(5); // Batch, add, field, param, one
      if(pos===2147483647)throw 1;
      visit(8); // push, field, param, Sample, byte, input, field, param
      if(pos<0||pos>=input.length)throw 4;
      const code=input[pos++];
      if(i===16)throw 5;
      record.writeUInt32LE(code,12+4*i);
      record.writeUInt32LE(i+1,8);
    }
    record.writeUInt32LE(n);
  }catch(tag){
    if(![1,3,4,5].includes(tag))throw tag;
    record.writeUInt16LE(tag,6);
  }
  record.writeUInt16LE(spent,4);
  return record;
}
function checkBlock(f,record,budget,model){
  assert.deepEqual(record,blockRecord(f,budget));
  if(f.invalidFrame)return;
  const tag=record.readUInt16LE(6),spent=record.readUInt16LE(4);
  const fault=({1:'Overflow',3:'Limit',4:'Bounds',5:'Capacity'})[tag];
  assert.deepEqual(tag?{fault,spent}:{value:record.readUInt32LE(),spent},model(budget));
}
module.exports={block,blocks,invalidFrames,budgets,blockReference,checkBlock,blockRecord};
