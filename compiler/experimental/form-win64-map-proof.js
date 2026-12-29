'use strict';
const assert=require('node:assert/strict');
const {decodeSixteen}=require('./form-wide-layout');

// Independently assembled from the fixture data, with label-based branches.
function mapReference({codes,at,delta}){
  const a=['OPTION CASEMAP:NONE','PUBLIC witness','PUBLIC winend','.code','witness PROC',
    'xor eax,eax',...[8,12,16,20].map(d=>'mov DWORD PTR [rsp+'+d+'],eax')];
  const lit=x=>'0'+(x>>>0).toString(16)+'h';
  function guard(n,label){
    a.push('cmp ecx,'+n,'jae short '+label,'mov eax,30000h','add eax,ecx',
      'shl rax,32','ret',label+':');
  }
  const total=3+7*codes.length+Number(at!==null);
  for(const [i,x] of codes.entries()){
    const spent=3+codes.length*3+4*(i+1);
    guard(spent,'item_ready'+i);
    a.push('mov eax,'+lit(x),'mov edx,'+lit(delta==='i'?i:delta),
      'sub eax,edx','jno short store_value'+i,'mov eax,'+(65536+spent),
      'shl rax,32','ret','store_value'+i+':',
      'mov DWORD PTR [rsp+'+(12+4*i)+'],eax','inc DWORD PTR [rsp+8]');
  }
  if(at!==null||!codes.length)guard(total,'read_result');
  if(at===null)a.push('mov eax,DWORD PTR [rsp+8]');
  else a.push('mov edx,'+lit(at),'cmp edx,DWORD PTR [rsp+8]','jb short in_range',
    'mov eax,'+(262144+total),'shl rax,32','ret','in_range:',
    'mov eax,DWORD PTR [rsp+rdx*4+12]');
  return a.concat('mov DWORD PTR [rsp+24],eax','mov DWORD PTR [rsp+28],'+total,
    'mov rax,QWORD PTR [rsp+24]','ret','witness ENDP','winend LABEL BYTE','END','').join('\n');
}

// Interpret visits one at a time. Check the observed partial destination
// independently from the packed result and from the source evaluator.
function mapRecord({codes,at,delta},budget,wide=false){
  const record=Buffer.alloc(wide?88:24);
  let spent=0;
  function tick(){if(spent===budget)throw 3;spent++;}
  try{
    tick();tick(); // terminal, map
    for(const _ of codes)tick(); // push nodes, outermost first
    tick(); // empty
    for(const _ of codes){tick();tick();} // constructors and literals
    const values=[];
    for(const [i,x] of codes.entries()){
      tick();tick();tick();tick(); // sub, field, parameter, RHS
      const value=BigInt(x)-BigInt(delta==='i'?i:delta);
      if(BigInt.asIntN(32,value)!==value)throw 1;
      values.push(Number(value));
      record.writeInt32LE(Number(value),12+4*i);
      record.writeUInt32LE(values.length,8);
    }
    if(at!==null){
      tick();
      if(at<0||at>=values.length)throw 4;
    }
    record.writeInt32LE(at===null?values.length:values[at],0);
  }catch(tag){
    if(![1,3,4].includes(tag))throw tag;
    record.writeUInt16LE(tag,6);
  }
  record.writeUInt16LE(spent,4);
  return record;
}

function checkMap(f,record,budget,model,wide=false){
  assert.deepEqual(record,mapRecord(f,budget,wide));
  const slot=Buffer.alloc(80);
  record.copy(slot,0,8,wide?88:24);
  const count=record.readUInt32LE(8);
  assert(count<=f.codes.length&&count<=(wide?16:3));
  assert.equal(decodeSixteen(f.source,'Values','Values',slot).items.length,count);
  const spent=record.readUInt16LE(4),tag=record.readUInt16LE(6);
  const got=tag?{fault:({1:'Overflow',3:'Limit',4:'Bounds'})[tag],spent}:
    {value:record.readInt32LE(0),spent};
  assert.deepEqual(got,model(budget));
}
module.exports={mapRecord,mapReference,checkMap};
