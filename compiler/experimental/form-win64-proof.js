'use strict';
// Test-only witnesses for the fixed projection corpus. No tool invocation.
const assert=require('node:assert/strict');

// Independent reference from typed test data, never from emitter IR.
function reference({values,lane,transfer}){
  const lines=['OPTION CASEMAP:NONE','PUBLIC witness','PUBLIC winend','.code','witness PROC',
    'xor eax,eax',...[8,12,16,20].map(n=>'mov DWORD PTR [rsp+'+n+'],eax')];
  const literal=x=>'0'+(Number(x)>>>0).toString(16)+'h';
  const finish=()=>lines.concat('witness ENDP','winend LABEL BYTE','END','').join('\n');
  let cost=2;
  const args=transfer?values.concat([transfer.arg]):values;
  for(const [i,x] of args.entries()){
    const binary=Array.isArray(x);
    cost+=binary?3:1;
    lines.push('cmp ecx,'+cost,'jae short ready'+i,'mov eax,30000h','add eax,ecx',
      'shl rax,32','ret','ready'+i+':');
    if(binary){
      const [op,a,b]=x;
      if(op==='div' && (!b || BigInt(a)/BigInt(b)>2147483647n)){
        lines.push('mov eax,'+literal((b?65536:131072)+cost),'shl rax,32','ret');
        return finish();
      }
      lines.push('mov eax,'+literal(a),'mov r8d,'+literal(b));
      if(op==='div')lines.push('cdq','idiv r8d');
      else lines.push(({add:'add',sub:'sub',mul:'imul'})[op]+' eax,r8d','jno short store'+i,
        'mov eax,'+(65536+cost),'shl rax,32','ret','store'+i+':');
    }else lines.push('mov eax,'+literal(x));
    if(i<values.length)lines.push('mov DWORD PTR [rsp+'+(8+4*i)+'],eax');
  }
  if(transfer){
    cost+=4;
    lines.push('mov edx,eax','mov r8d,ecx',
      values.length===1?'mov ecx,DWORD PTR [rsp+8]':'mov rcx,QWORD PTR [rsp+8]',
      'xor eax,eax','mov QWORD PTR [rsp+8],rax','jmp short receive_value',
      'bad_result:','mov eax,'+(65536+cost),'shl rax,32','ret',
      'receive_value:','mov QWORD PTR [rsp+8],rcx','cmp r8d,'+cost,'jae short subtract_value',
      'mov eax,30000h','add eax,r8d','shl rax,32','ret','subtract_value:');
    if(lane)lines.push('shr rcx,32');
    lines.push('mov eax,ecx');
    if(transfer.rhs!=='index')lines.push('mov edx,'+literal(transfer.rhs));
    lines.push('sub eax,edx','jo short bad_result');
  }else lines.push('mov eax,DWORD PTR [rsp+'+(8+4*lane)+']');
  lines.push('mov DWORD PTR [rsp+24],eax',
    'mov DWORD PTR [rsp+28],'+cost,'mov rax,QWORD PTR [rsp+24]','ret');
  return finish();
}

function objectText(obj,fold=false){
  const n=obj.length-82;
  assert(n>0&&n<=256);
  const words=(start,count)=>Array.from({length:count},(_,i)=>obj.readUInt32LE(start+4*i));
  assert.deepEqual(words(0,5),[0x18664,0,60+n,1,0]);
  assert.equal(obj.toString('hex',20,28),'2e74657874000000');
  assert.deepEqual(words(28,8),[0,0,n,60,0,0,0,0x60500020]);
  assert.equal(obj.toString('latin1',60+n,68+n),fold?'formfold':'formleaf');
  assert.deepEqual(words(68+n,2),[0,0x200001]);
  assert.equal(obj.readUInt16LE(76+n),2);
  assert.equal(obj.readUInt32LE(78+n),4);
  return obj.subarray(60,60+n);
}

function masmText(obj){
  // Both public labels fit the inline COFF symbol name field.
  assert(obj.length<=65536 && obj.readUInt16LE(0)===0x8664 && obj.readUInt16LE(16)===0);
  const count=obj.readUInt16LE(2),at=obj.readUInt32LE(8),size=obj.readUInt32LE(12);
  assert(count>=1 && count<=16 && at>=20+40*count && at+18*size+4<=obj.length);
  const found=new Map();
  for(let i=0;i<size;){
    const p=at+18*i,name=obj.toString('latin1',p,p+8).replace(/\0+$/,'');
    if(name==='witness'||name==='winend'){
      assert.equal(obj[p+16],2);
      assert(!found.has(name));
      found.set(name,[obj.readUInt16LE(p+12),obj.readUInt32LE(p+8)]);
    }
    i+=1+obj[p+17];assert(i<=size);
  }
  assert.equal(found.size,2);
  const [section,start]=found.get('witness'),[last,end]=found.get('winend');
  assert(section===last && section>=1 && section<=count && start===0 && end>0 && end<=256);
  const s=20+40*(section-1),n=obj.readUInt32LE(s+16),offset=obj.readUInt32LE(s+20);
  assert(['.text','.text$mn'].includes(obj.toString('latin1',s,s+8).replace(/\0+$/,'')));
  assert.equal(obj.readUInt32LE(s+36)&0xe0000020,0x60000020);
  assert.equal(obj.readUInt16LE(s+32),0);
  assert(offset>=20+40*count && offset+n<=at && end<=n);
  return obj.subarray(offset,offset+end);
}

function linked(pe,map,code,fold=false){
  const symbols=fold?[...map.matchAll(/^\s*([\da-f]{4}):([\da-f]{8})\s+formfold\s+([\da-f]{16})\s+/gim)]:
    [...map.matchAll(/^\s*([\da-f]{4}):([\da-f]{8})\s+formleaf\s+([\da-f]{16})\s+/gim)];
  assert.equal(symbols.length,1);
  assert.equal(pe.toString('latin1',0,2),'MZ');
  const p=pe.readUInt32LE(60);
  assert.equal(pe.readUInt32LE(p),0x4550);
  assert.equal(pe.readUInt16LE(p+4),0x8664);
  const count=pe.readUInt16LE(p+6),opt=p+24,sz=pe.readUInt16LE(p+20);
  assert(count>=1 && count<=96 && sz>=112 && opt+sz+40*count<=pe.length);
  assert.equal(pe.readUInt16LE(opt),0x20b);
  const rva=Number(BigInt('0x'+symbols[0][3])-pe.readBigUInt64LE(opt+24));
  assert(Number.isSafeInteger(rva)&&rva>=0);
  const hits=[];
  for(let i=0;i<count;i++){
    const s=opt+sz+40*i,delta=rva-pe.readUInt32LE(s+12);
    if(delta<0||delta>=pe.readUInt32LE(s+8))continue;
    assert.equal(pe.toString('hex',s,s+8),'2e74657874000000');
    assert.equal(pe.readUInt32LE(s+36)&0xe0000020,0x60000020);
    assert.equal(i+1,parseInt(symbols[0][1],16));
    assert.equal(delta,parseInt(symbols[0][2],16));
    assert(delta+code.length<=Math.min(pe.readUInt32LE(s+8),pe.readUInt32LE(s+16)));
    const pos=pe.readUInt32LE(s+20)+delta;
    assert.deepEqual(pe.subarray(pos,pos+code.length),code);
    hits.push(pos);
  }
  assert.equal(hits.length,1);
  return hits[0];
}
module.exports={objectText,masmText,linked,reference};
