'use strict';
const assert=require('node:assert/strict');
const {sum,count}=require('./form-input-cases');
const {encode}=require('./form-input');

function scanReference({field,text,fused,words,lo=48,hi=58}){
  return ['OPTION CASEMAP:NONE','PUBLIC witness','PUBLIC winend','.code','witness PROC',
    'cmp DWORD PTR [rdx],1','jne short bad_frame','mov eax,DWORD PTR [rdx+4]',
    ...(words?[
      'cmp eax,256','ja short bad_frame','je short begin_scan',
      'align_padding:','test al,7','je short check_word',
      'cmp BYTE PTR [rdx+rax*1+8],0','jne short bad_frame','inc eax','jmp short align_padding',
      'check_word:','cmp eax,256','je short begin_scan',
      'cmp QWORD PTR [rdx+rax*1+8],0','jne short bad_frame','add eax,8','jmp short check_word'
    ]:[
    'check_padding:','cmp eax,256','ja short bad_frame','je short begin_scan',
    'cmp BYTE PTR [rdx+rax*1+8],0','jne short bad_frame','inc eax','jmp short check_padding'
    ]),
    'bad_frame:','mov eax,0FFFFFFFFh','ret','begin_scan:','mov DWORD PTR [rsp+8],ecx',
    'xor eax,eax','mov DWORD PTR [rsp+12],eax','mov QWORD PTR [rsp+16],rax',
    'mov r10d,eax',text?'mov r9d,22':'mov r9d,21','next_block:','lea r11d,[r10+16]',
    'cmp r11d,DWORD PTR [rdx+4]','ja short remainder_block','add r9d,426','jmp short filter_start',
    'remainder_block:','inc DWORD PTR [rsp+12]','mov r11d,DWORD PTR [rdx+4]',
    'mov eax,r11d','and eax,15','imul eax,eax,25','add eax,24','add r9d,eax',
    ...(fused?[
      'filter_start:','xor ecx,ecx','cmp r10d,r11d','jae short charge_digits',
      'read_next:','movzx eax,BYTE PTR [rdx+r10*1+8]','cmp al,'+lo,'jb short advance_byte',
      'add r9d,2','cmp al,'+hi,'jae short advance_byte','add r9d,7',
      'lea ecx,[rcx+rax*1+'+(256-lo)+']','advance_byte:','inc r10d','cmp r10d,r11d',
      'jb short read_next','charge_digits:','cmp r9d,DWORD PTR [rsp+8]','ja short out_of_fuel',
      'movzx eax,cl','shr ecx,8','add DWORD PTR [rsp+16],ecx','add DWORD PTR [rsp+20],eax'
    ]:[
      'filter_start:','xor ecx,ecx','read_next:','cmp r10d,r11d','jae short charge_digits',
      'movzx eax,BYTE PTR [rdx+r10*1+8]','cmp al,48','jb short advance_byte',
      'add r9d,2','cmp al,58','jae short advance_byte','mov BYTE PTR [rsp+rcx*1+24],al',
      'inc ecx','advance_byte:','inc r10d','jmp short read_next',
      'charge_digits:','imul eax,ecx,7','add r9d,eax','cmp r9d,DWORD PTR [rsp+8]',
      'ja short out_of_fuel','xor r11d,r11d','map_loop:','cmp r11d,ecx','jae short count_digits',
      'sub BYTE PTR [rsp+r11*1+24],48','inc r11d','jmp short map_loop',
      'count_digits:','add DWORD PTR [rsp+16],ecx','xor r11d,r11d',
      'fold_loop:','cmp r11d,ecx','jae short save_pair','movzx eax,BYTE PTR [rsp+r11*1+24]',
      'add DWORD PTR [rsp+20],eax','inc r11d','jmp short fold_loop',
    ]),
    'save_pair:','mov rax,QWORD PTR [rsp+16]','mov QWORD PTR [r8],rax','add r8,8',
    'cmp DWORD PTR [rsp+12],0',fused?'je short next_block':'je next_block',
    'mov eax,DWORD PTR [rsp+'+(field==='sum'?20:16)+']','shl r9,32','or rax,r9','ret',
    'out_of_fuel:','mov eax,30000h','add eax,DWORD PTR [rsp+8]','shl rax,32','ret',
    'witness ENDP','winend LABEL BYTE','END',''].join('\n');
}

// Count the visits of each original expression separately. A committed
// Stats record is immutable, including when the next collect fails.
function schedule(input,lo=48,hi=58){
  const checkpoints=[],cuts=new Set([0,1,9999,10000]);
  let spent=0,state={count:0,sum:0};
  function visits(n){spent+=n;}
  function cut(){for(const d of [-1,0,1])cuts.add(spent+d);}
  visits(3);visits(6);visits(6);visits(6);cut(); // entry, summary, scan, finish to seed
  function collect(start,n){
    visits(2);visits(4);visits(4); // combine + old, map/filter/field/repeat, count + Batch
    const raw=[];
    for(let i=0;i<n;i++){
      visits(5);visits(8);
      assert(start+i<input.length&&i<16);
      raw.push(input[start+i]);
    }
    cut();
    const kept=[];
    for(const c of raw){
      visits(3);visits(4);visits(4);
      if(c<lo)visits(1);
      else{visits(3);if(c<hi)kept.push(c);}
    }
    cut();
    const values=kept.map(c=>{visits(4);return c-lo;});
    cut();
    visits(6);
    const count=state.count+values.length;
    visits(4);
    let sum=state.sum;
    for(const value of values){visits(3);sum+=value;}
    assert(count<=256&&sum<=256*(hi-lo-1));
    state=Object.freeze({count,sum,spent});
    checkpoints.push(state);
    cut();
  }
  const full=Math.floor(input.length/16);
  for(let i=0;i<full;i++){visits(6);collect(i*16,16);}
  visits(4);collect(full*16,input.length-full*16);
  return {checkpoints,cuts:[...cuts].sort((a,b)=>a-b)};
}
function fixture(input,field){
  const {checkpoints,cuts}=schedule(input);
  const batch=cuts.flatMap(n=>[BigInt(n),0xabcdefff00000000n+BigInt(n)]);
  return {scan:true,input,source:field==='sum'?sum:count,field,checkpoints,cuts,batch};
}
const mixed=Buffer.from(Array.from({length:256},(_,i)=>[0,255,47,48,49,57,58,128,50,9,55][(i*7+i%5)%11]));
const edge=Buffer.alloc(256,65);
for(let j=0;j<16;j++){edge[j*16]=48+j%10;edge[j*16+15]=57-j%10;}
const inputs=[...[0,1,15,16,17,31,32,33,127,240,255,256].map(n=>mixed.subarray(0,n)),
  edge,Buffer.alloc(256,57),Buffer.alloc(256,255),Buffer.alloc(256,0),Buffer.from('0123456789abcde98')];
const scans=inputs.flatMap(b=>['count','sum'].map(field=>fixture(b,field)));
const invalidScans=[0,1,2,3,4].map(i=>{
  const f=fixture(edge.subarray(0,17),i%2?'count':'sum');
  const invalidFrame=Buffer.from(encode(f.input));
  if(i<3)invalidFrame.writeUInt32LE([0,257,0xffffffff][i],i?4:0);
  else invalidFrame[i===3?25:263]=1;
  return {...f,invalidFrame};
});
function scanRecord(f,budget){
  const record=Buffer.alloc(144,0xff);
  record.fill(0,0,8);
  if(f.invalidFrame){record.writeUInt32LE(0xffffffff);return record;}
  for(const [i,s] of f.checkpoints.entries()){
    if(s.spent>budget){
      record.writeUInt16LE(budget,4);record.writeUInt16LE(3,6);
      return record;
    }
    record.writeInt32LE(s.count,8+8*i);record.writeInt32LE(s.sum,12+8*i);
  }
  const last=f.checkpoints.at(-1);
  record.writeUInt32LE(last[f.field]);record.writeUInt16LE(last.spent,4);
  return record;
}
function checkScan(f,record,budget,model){
  assert.deepEqual(record,scanRecord(f,budget));
  if(f.invalidFrame)return;
  const tag=record.readUInt16LE(6),spent=record.readUInt16LE(4);
  assert.deepEqual(tag?{fault:'Limit',spent}:{value:record.readUInt32LE(),spent},model(budget));
}
module.exports={schedule,scans,invalidScans,scanReference,scanRecord,checkScan};
