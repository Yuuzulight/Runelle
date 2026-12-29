'use strict';
const assert=require('node:assert/strict');
const {full,controls,format}=require('./form-text-cases');
const {ramp}=require('./form-input-cases');
const {schedule,scanRecord,invalidScans}=require('./form-win64-scan');
const {encode,decode}=require('./form-text');
const {scanReference}=require('./form-win64-scan');
const batch=cuts=>[...new Set([...cuts,9999,10000])].flatMap(n=>[BigInt(n),0xabcdefff00000000n+BigInt(n)]);
function stats(input){
  const {checkpoints,cuts}=schedule(input),last=checkpoints.at(-1);
  const value='bytes='+input.length+' digits='+last.count+' digitSum='+last.sum;
  const before=last.spent+11,spent=before+Buffer.byteLength(value);
  const budgets=cuts.filter(b=>b<9999).map(n=>n+1);
  for(let i=last.spent;i<=spent+1;i++)budgets.push(i);
  return {source:full,field:'count',input,text:true,checkpoints,value,before,spent,
    batch:batch([0,...budgets]),template:['bytes=',0,' digits=',1,' digitSum=',2]};
}
function control(source,template,values,value,tag=0){
  const before=tag?4:5+template.filter(x=>typeof x==='number').length;
  const spent=before+Buffer.byteLength(value);
  return {source,template,values,value,tag,before,spent,input:Buffer.alloc(0),text:true,
    batch:batch(Array.from({length:spent+2},(_,i)=>i))};
}
const sources=[
  control(controls[0][0],[0,'/',1,'/',2],[-2147483648,0,2147483647],controls[0][1]),
  control(controls[1][0],['x'.repeat(53),2],[1,2,-2147483648],controls[1][1]),
  control(controls[2][0],[],[0,0,0],''),
  control(controls[3][0],['z'.repeat(64)],[0,0,0],controls[3][1]),
  control(controls[4][0],['🌙',1,'é',0,1,'\n'],[-12,45,0],controls[4][1]),
  control(controls[5][0],['\ufeff\0',0],[-1,2,3],controls[5][1]),
  control(controls[6][0],[2],[0,0,0],'',1),
  control(format('${a}','div(1,0),add(2147483647,1),0'),[0],[0,0,0],'',2)
];
const bytes=Buffer.from(Array.from({length:256},(_,i)=>[0,47,48,57,58,255,51,13,55,128][(i*3+Math.floor(i/16))%10]));
const texts=[...[0,1,15,16,17,31,32,33,127,255,256].map(n=>bytes.subarray(0,n)),
  ramp(35),Buffer.alloc(256,57),Buffer.alloc(256,0),Buffer.from('a99.1z20')].map(stats).concat(sources);
const invalidTexts=invalidScans.map(f=>({...stats(f.input),invalidFrame:f.invalidFrame}));

function checkTemplate(f,compiled){
  const bytes=f.template.flatMap(x=>typeof x==='number'?[252+x]:Array.from(Buffer.from(x)));
  const template=Buffer.alloc(65,255);
  template.set(bytes);
  assert.deepEqual(compiled.template,template);
  assert.deepEqual(compiled.values,f.values);
}

function textRecord(f,b){
  const r=Buffer.alloc(240,255);
  if(f.invalidFrame){r.writeUInt32LE(0xffffffff);r.writeUInt32LE(0,4);return r;}
  if(f.values){
    r.fill(0,0,8);
    r.writeUInt16LE(Math.min(b,f.before),4);
    r.writeUInt16LE(b<f.before?3:f.tag,6);
    f.values.forEach((v,i)=>r.writeInt32LE(v,144+i*4));
  }else{
    scanRecord(f,Math.max(0,b-1)).copy(r);
    r.writeUInt16LE(Math.min(b,r.readUInt16LE(4)+1),4);
    r.writeUInt32LE(f.input.length,144);
    r.fill(0,148,156);
    if(!r.readUInt16LE(6)){
      const {count,sum}=f.checkpoints.at(-1);
      r.writeUInt32LE(count,148);r.writeUInt32LE(sum,152);
    }
  }
  r.copy(r,156,4,8);
  const answer=b<f.spent?{fault:'Limit',spent:Math.min(b,f.before)}:f.tag?
    {fault:f.tag===1?'Overflow':'Division',spent:f.before}:{value:f.value,spent:f.spent};
  encode(answer).copy(r,160);
  return r;
}
function checkText(f,record,b,model){
  assert.deepEqual(record,textRecord(f,b));
  if(f.invalidFrame)return;
  const answer=model(b);
  const bytes=record.subarray(160);
  assert.deepEqual(bytes,encode(answer));
  assert.deepEqual(decode(bytes,'String',b),answer);
}

function firstReference(f){
  if(!f.values)return scanReference(f);
  return ['OPTION CASEMAP:NONE','PUBLIC witness','PUBLIC winend','.code','witness PROC',
    'cmp ecx,'+f.before,'jae short args_ready','mov eax,30000h','add eax,ecx','shl rax,32','ret',
    'args_ready:','mov eax,'+(65536*f.tag+f.before),'shl rax,32','ret','witness ENDP',
    'winend LABEL BYTE','END',''].join('\n');
}

function textReference(f){
  const room=['cmp r10d,64','jae short bad_text'];
  return ['OPTION CASEMAP:NONE','PUBLIC witness','PUBLIC winend','.code','witness PROC',
    'mov DWORD PTR [rsp+8],ecx','mov QWORD PTR [rsp+16],rdx','mov r10d,DWORD PTR [rdx+12]',
    'movzx eax,r10w','shr r10d,16','test r10d,r10d','je short enter_format',
    'add r10d,7FFFFFFFh','jmp format_fault','enter_format:','add eax,'+(f.values?0:10),
    'cmp eax,DWORD PTR [rsp+8]','jbe short args_ready','mov eax,DWORD PTR [rsp+8]',
    'jmp byte_limit','args_ready:','mov QWORD PTR [r8+8],rax','xor r10d,r10d','mov r11d,10',
    'next_token:','movzx eax,BYTE PTR [r9]','inc r9','cmp al,255','je short finish_text',
    'cmp al,252','jae short decimal_arg',...room,'mov BYTE PTR [r8+r10*1+16],al',
    'inc r10d','jmp short next_token','bad_text:','mov eax,0FFFFFFFFh','ret',
    'decimal_arg:','sub eax,252','mov rdx,QWORD PTR [rsp+16]','mov eax,DWORD PTR [rdx+rax*4]',
    'test eax,eax','jns short unsigned_value',...room,'mov BYTE PTR [r8+r10*1+16],45',
    'inc r10d','neg eax','unsigned_value:','xor ecx,ecx','divide_digit:','xor edx,edx',
    'div r11d','add dl,48','mov BYTE PTR [rsp+rcx*1+24],dl','inc ecx','test eax,eax',
    'jne short divide_digit','copy_digit:','dec ecx','mov al,BYTE PTR [rsp+rcx*1+24]',
    ...room,'mov BYTE PTR [r8+r10*1+16],al','inc r10d','test ecx,ecx','jne short copy_digit',
    'jmp short next_token','finish_text:','mov eax,DWORD PTR [r8+8]','add eax,r10d',
    'cmp eax,DWORD PTR [rsp+8]','ja short short_output','mov QWORD PTR [r8+8],rax',
    'mov QWORD PTR [r8],r10','mov eax,r10d','jmp short zero_tail',
    'short_output:','mov eax,DWORD PTR [r8+8]','byte_limit:','mov r10d,80000002h',
    'format_fault:','mov QWORD PTR [r8],r10','mov QWORD PTR [r8+8],rax','xor eax,eax',
    'zero_tail:','cmp eax,64','jae short text_done','mov BYTE PTR [r8+rax*1+16],0',
    'inc eax','jmp short zero_tail','text_done:','mov rax,QWORD PTR [r8]','ret',
    'witness ENDP','winend LABEL BYTE','END',''].join('\n');
}
module.exports={texts,invalidTexts,textRecord,checkText,checkTemplate,firstReference,textReference};
