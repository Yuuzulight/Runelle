'use strict';
const assert=require('node:assert/strict');
const {entry}=require('./form-input-cases');
const {encode}=require('./form-input');
const {digitRecord}=require('./form-win64-digits');
const chain='repeat(length(input()),Batch(0,Samples()),readNext).items.filter(digit).map(Values,value)';
function fixture(input,count=0,sum=0,field='sum'){
  const source=entry('combine(Stats('+count+','+sum+'),'+chain+').'+field);
  return {source,input:Buffer.from(input),count,sum,field,digits:true,combine:true};
}
const min=-2147483648,max=2147483647;
const inputs=['','x?!/A:','0','9','06.20a9','9123746508830052','9999999999999999',
  [0,255,48,57,47,58,128,49],Buffer.alloc(17,57),Buffer.alloc(256,255)];
const combines=[
  ...inputs.flatMap(input=>['sum','count'].map(field=>fixture(input,0,0,field))),
  fixture('95/2',4,78),fixture('95/2',4,78,'count'),fixture('80',min,min),
  fixture('9',max,max),fixture('9',max,max,'count'),fixture('9',0,max,'count'),
  fixture('9',0,max),fixture('82',max-2,max-9),fixture('82',max-2,max-10),
  fixture('99',max-1,max),fixture('xyz',max,max),fixture('0',0,max),
  fixture('0000000000000009',max-16,max-8),fixture(Buffer.alloc(17,56),max,max)
];
const invalidCombines=[0,1,2,3].map(i=>{
  const f=fixture('59',max,max),invalidFrame=Buffer.from(encode(f.input));
  if(i<2)invalidFrame.writeUInt32LE(i===0?0:257,4*i);
  else invalidFrame[i===2?10:263]=65;
  return {...f,invalidFrame};
});
const combineBudgets=[...Array.from({length:570},(_,i)=>i),9999,10000]
  .flatMap(n=>[BigInt(n),0xabcdefff00000000n+BigInt(n)]);

function foldReference({count,sum,field}){
  const literal=v=>'0'+(v>>>0).toString(16)+'h';
  const charge=n=>['add DWORD PTR [rsp+8],'+n,'cmp ecx,DWORD PTR [rsp+8]','jb short exhausted'];
  return ['OPTION CASEMAP:NONE','PUBLIC witness','PUBLIC winend','.code','witness PROC',
    'cmp DWORD PTR [rdx],16','ja short invalid_state','cmp r8d,14','jb short invalid_state',
    'cmp r8d,510','ja short invalid_state','mov DWORD PTR [rsp+8],r8d',
    'cmp ecx,DWORD PTR [rsp+8]','jb short invalid_state',...charge(6),
    'mov r9d,'+literal(count),'add r9d,DWORD PTR [rdx]','jo short add_fault',
    ...charge(4),'mov r10d,'+literal(sum),'mov r11d,0','next_value:',
    'cmp r11d,DWORD PTR [rdx]','jae short projected',...charge(3),
    'add r10d,DWORD PTR [rdx+r11*4+4]','jo short add_fault','inc r11d','jmp short next_value',
    'projected:','mov DWORD PTR [rsp+16],'+(field==='sum'?'r10d':'r9d'),
    'mov eax,DWORD PTR [rsp+8]','mov DWORD PTR [rsp+20],eax','mov rax,QWORD PTR [rsp+16]','ret',
    'invalid_state:','mov eax,0FFFFFFFFh','ret','exhausted:','mov eax,30000h','add eax,ecx',
    'shl rax,32','ret','add_fault:','mov eax,10000h','add eax,DWORD PTR [rsp+8]',
    'shl rax,32','ret','witness ENDP','winend LABEL BYTE','END',''].join('\n');
}
function combineRecord(f,budget){
  // Field, call and constructor with two literals replace the size node.
  const r=digitRecord(f,Math.max(0,budget-4));
  if(f.invalidFrame)return r;
  let spent=Math.min(budget,r.readUInt16LE(4)+4);
  let tag=r.readUInt16LE(6);
  function visit(n){while(n--){if(spent===budget)throw 3;spent++;}}
  function checked(x,y){
    const v=BigInt(x)+BigInt(y);
    if(BigInt.asIntN(32,v)!==v)throw 1;
    return Number(v);
  }
  if(!tag)try{
    visit(1);visit(1);visit(2);visit(2);
    const count=checked(f.count,r.readUInt32LE(8));
    visit(1);visit(1);visit(2);
    let sum=f.sum;
    for(let i=0;i<r.readUInt32LE(8);i++){
      visit(3);
      sum=checked(sum,r.readInt32LE(12+4*i));
    }
    r.writeInt32LE(f.field==='sum'?sum:count);
  }catch(e){
    if(e!==1&&e!==3)throw e;
    tag=e;
    r.writeInt32LE(0);
  }
  r.writeUInt16LE(spent,4);
  r.writeUInt16LE(tag,6);
  return r;
}
function checkCombine(f,record,budget,model){
  assert.deepEqual(record,combineRecord(f,budget));
  if(f.invalidFrame)return;
  const tag=record.readUInt16LE(6),spent=record.readUInt16LE(4);
  const fault=({1:'Overflow',3:'Limit',5:'Capacity'})[tag];
  assert.deepEqual(tag?{fault,spent}:{value:record.readInt32LE(),spent},model(budget));
}
module.exports={combines,invalidCombines,combineBudgets,foldReference,combineRecord,checkCombine};
