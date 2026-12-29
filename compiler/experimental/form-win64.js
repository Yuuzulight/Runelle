'use strict';

// Private Forms1 leaves. The separate Sixteen1 wide ABI is described below.
// Forms1 takes only a budget in ECX (trusted caller, 0..10000).
const {layout}=require('./form-layout');

function compileProjection(source,wire,target) {
  if (target!=='windows-x64') throw Error('Unsupported target');
  const {plan}=layout(source,wire); // canonical verification, source and AST layout binding
  const [version,defs,fns]=JSON.parse(wire);
  const [,rows]=JSON.parse(plan);
  function requireShape(ok) { if(!ok) throw Error('Unsupported Win64 projection'); }
  requireShape(version==='Forms1' && defs.length===1 && fns.length===1);
  const [[name,fields]]=rows,[[params,type,root]]=fns;
  requireShape(!params.length && root[0]==='field' && root[2][0]===name);
  const index=root[2][1],ctor=root[3][0];
  requireShape(ctor[0]==='construct' && ctor[1]===name && fields.length>=1 && fields.length<=4);
  requireShape(fields[index]?.[1]===type && fields.length===ctor[3].length);
  // Check even the tail after a statically faulting field.
  for(const [i,[op,t,,args]] of ctor[3].entries()){
    requireShape(fields[i][1]===t && fields[i][2]===4*i);
    requireShape(op==='const' || (t==='Int' && ['add','sub','mul','div'].includes(op) &&
      args.length===2 && args.every(a=>a[0]==='const' && a[1]==='Int')));
  }

  return encode(type,fields,index,ctor);
}

// Exactly one statically resolved tail call, no dynamic code or pointers.
// Windows x64 passes 4- and 8-byte aggregates as integers, not by reference.
function compileTransfer(source,wire,target){
  if(target!=='windows-x64')throw Error('Unsupported target');
  const {plan}=layout(source,wire);
  const [version,defs,fns]=JSON.parse(wire);
  const [,rows]=JSON.parse(plan);
  function check(ok){if(!ok)throw Error('Unsupported Win64 transfer');}
  check(version==='Forms1'&&defs.length===1&&fns.length===2);
  const [[name,fields]]=rows,[[params,result,body],[entry,type,root]]=fns;
  check(fields.length===1||fields.length===2);
  check(!entry.length&&type==='Int'&&result==='Int'&&params.length===2&&
    params[0]===name&&params[1]==='Int'&&root[0]==='call'&&root[2]===0);
  const [ctor,indexArg]=root[3];
  check(ctor[0]==='construct'&&ctor[1]===name&&ctor[3].length===fields.length);
  check(body[0]==='sub');
  const [field,rhs]=body[3];
  check(field[0]==='field'&&field[2][0]===name&&field[3][0][0]==='param'&&field[3][0][2]===0);
  const lane=field[2][1];
  check(fields[lane]?.[1]==='Int'&&(rhs[0]==='const'||(rhs[0]==='param'&&rhs[2]===1)));
  // Verify both arguments in full even when construction will fault.
  const args=[...ctor[3],indexArg];
  for(const [i,[op,t,,xs]] of args.entries()){
    if(i<fields.length)check(fields[i][1]===t&&fields[i][2]===4*i);
    check(op==='const'||(t==='Int'&&['add','sub','mul','div'].includes(op)&&
      xs.length===2&&xs.every(n=>n[0]==='const'&&n[1]==='Int')));
  }
  return encode(type,fields,lane,ctor,{indexArg,rhs});
}

function encode(type,fields,index,ctor,transfer){
  const bytes=[];
  const emit=hex=>bytes.push(...Buffer.from(hex,'hex'));
  const imm=n=>bytes.push(n&255,n>>>8&255,n>>>16&255,n>>>24);
  const eax=n=>{emit('b8');imm(n);};
  // Low 32 bits hold the value. Above it: spent (16), fault (16).
  // Fault payload is zero, including when a later field fails.
  const fault=tag=>{eax(tag*65536+spent);emit('48c1e020c3');};
  let spent=2; // projection or root call, then constructor
  emit('33c0');
  for(let i=0;i<4;i++){emit('894424');bytes.push(8+4*i);}
  const nodes=transfer?[...ctor[3],transfer.indexArg]:ctor[3];
  for(const [i,[op,,value,args]] of nodes.entries()){
    // All operands here are total literals. Exhaustion before the field
    // completes consumes exactly the available budget and cannot do work
    // with a higher-priority fault.
    spent+=1+args.length;
    emit('83f9');bytes.push(spent);emit('730c'); // jae past Limit
    eax(3<<16);emit('03c148c1e020c3');
    if(op==='const') eax(value);
    else {
      const a=args[0][2],b=args[1][2];
      if(op==='div' && (b===0 || (a===-2147483648 && b===-1))){
        fault(b===0?2:1);
        return {type,object:coff(bytes)};
      }
      eax(a);emit('41b8');imm(b);
      if(op==='div') emit('9941f7f8'); // cdq; idiv r8d
      else {
        emit({add:'4103c0',sub:'412bc0',mul:'410fafc0'}[op]);
        emit('710a');fault(1); // jno past Overflow
      }
    }
    if(i<fields.length){emit('894424');bytes.push(8+fields[i][2]);}
  }
  // 16 bytes of aligned home space for the completed form. Compose
  // the result in the following eight bytes. Final eight stay untouched.
  if(transfer){
    // EDX = index, R8D = budget. RCX owns a copy of the packed form.
    // Clear the old argument slot before the fixed internal tail jump.
    emit('8bd0448bc1');
    emit(fields.length===1?'8b4c2408':'488b4c2408');
    emit('33c04889442408eb0a');
    spent+=4; // sub, field, parameter, literal or index parameter
    const overflow=bytes.length;
    fault(1);
    // Callee homes the received bits for the ABI probe. Neither its
    // result nor the checked subtraction reads the constructor slot.
    emit('48894c24084183f8');bytes.push(spent);emit('730d');
    eax(3<<16);emit('4103c048c1e020c3');
    if(index===1)emit('48c1e920');
    emit('8bc1');
    if(transfer.rhs[0]==='const'){emit('ba');imm(transfer.rhs[2]);}
    emit('2bc270'); // sub eax,edx; jo overflow
    const disp=overflow-bytes.length-1;
    if(disp< -128||disp>=0)throw Error('Win64 transfer displacement');
    bytes.push(disp&255);
  }else{
    emit('8b4424');bytes.push(8+fields[index][2]);
  }
  emit('89442418c744241c');imm(spent);emit('488b442418c3');
  return {type,object:coff(bytes)};
}

function coff(bytes,fold=false) {
  if(bytes.length<1 || bytes.length>256)throw Error('Win64 projection size');
  const sym=60+bytes.length,out=Buffer.alloc(sym+22);
  out.writeUInt16LE(0x8664,0);out.writeUInt16LE(1,2);
  out.writeUInt32LE(sym,8);out.writeUInt32LE(1,12);
  out.write('.text',20);out.writeUInt32LE(bytes.length,36);
  out.writeUInt32LE(60,40);out.writeUInt32LE(0x60500020,56);
  out.set(bytes,60);out.write(fold?'formfold':'formleaf',sym);
  out.writeUInt16LE(1,sym+12);out.writeUInt16LE(0x20,sym+14);
  out[sym+16]=2;out.writeUInt32LE(4,sym+18);
  return out;
}

// Closed Sixteen1 push chain followed by one map and a terminal size
// or checked literal at. No alias of the input or result can escape.
function mapShape(source,wire,target,limit){
  if(target!=='windows-x64')throw Error('Unsupported target');
  const {plan}=require('./form-wide-layout').sixteenLayout(source,wire);
  const [version,defs,fns]=JSON.parse(wire),[slots,rows]=JSON.parse(plan);
  function check(ok){if(!ok)throw Error('Unsupported Win64 bounded map');}
  check(version==='Sixteen1'&&slots==='SixteenSlots1'&&defs.length===3&&fns.length===2);
  const [[params,ret,body],[entry,out,root]]=fns;
  check(!entry.length&&out==='Int'&&ret==='Int'&&params.length===2&&params[1]==='Int');
  const [item]=params,types=new Map(rows),fields=types.get(item);
  check(fields?.length===1&&fields[0][1]==='Int'&&fields[0][2]===0&&fields[0][3]===4);
  const [map,at]=root[3];
  check((root[0]==='size'||(root[0]==='at'&&at[0]==='const'))&&map[0]==='map');
  const [src,id]=map[2],dst=map[1];
  check(id===0&&src!==dst&&root[2]===dst);
  for(const [name,element] of [[src,item],[dst,'Int']]){
    const [t,cap,start,offsets]=types.get(name);
    check(t===element&&cap===16&&start===0&&offsets.length===16&&
      offsets.every((n,i)=>n===4*(i+1)&&n+4<=80));
  }
  check(body[0]==='sub');
  const [field,rhs]=body[3];
  check(field[0]==='field'&&field[2][0]===item&&field[2][1]===0&&
    field[3][0][0]==='param'&&field[3][0][2]===0);
  check(rhs[0]==='const'||(rhs[0]==='param'&&rhs[2]===1));
  const codes=[];
  let receiver=map[3][0];
  while(receiver[0]==='push'){
    const [prev,record]=receiver[3];
    check(codes.length<limit&&receiver[1]===src&&record[0]==='construct'&&
      record[1]===item&&record[3].length===1&&record[3][0][0]==='const');
    codes.unshift(record[3][0][2]);
    receiver=prev;
  }
  check(receiver[0]==='empty'&&receiver[1]===src);
  return {out,codes,rhs,at,dst,src,types};
}

function compileBoundedMap(source,wire,target){
  const {out,codes,rhs,at,dst,types}=mapShape(source,wire,target,3);
  // Literal receiver construction is total. At most 1+2+3 push slots
  // and three map copies, well below 4096. Never truncate a wider input.
  const bytes=[],emit=h=>bytes.push(...Buffer.from(h,'hex'));
  const imm=n=>bytes.push(n&255,n>>>8&255,n>>>16&255,n>>>24);
  let visits=3+3*codes.length; // size/at, map, empty, then push + record + literal
  function budget(){
    emit('83f9');bytes.push(visits);emit('730cb8');imm(3<<16);
    emit('03c148c1e020c3');
  }
  function fault(tag){emit('b8');imm((tag<<16)+visits);emit('48c1e020c3');}
  emit('33c0');
  for(const off of [8,12,16,20]){emit('894424');bytes.push(off);}
  for(const [i,code] of codes.entries()){
    // Inline the verified body with the current by-value code and index.
    // Arithmetic faults precede publication and all later callbacks.
    visits+=4;budget();
    emit('b8');imm(code);emit('ba');imm(rhs[0]==='const'?rhs[2]:i);
    emit('2bc2710a');fault(1);
    emit('894424');bytes.push(8+types.get(dst)[3][i]);
    emit('ff442408'); // commit exactly one lane
  }
  if(at){
    visits++;budget();
    emit('ba');imm(at[2]);
    emit('3b542408720a');fault(4); // unsigned index < completed length
    emit('8b44940c');
  }else{
    if(!codes.length)budget();
    emit('8b442408');
  }
  emit('89442418c744241c');imm(visits);emit('488b442418c3');
  return {type:out,object:coff(bytes)};
}

// Private Win64 call boundary. Caller supplies an aligned by-value copy
// (RDX) and a distinct aligned destination (R8). No retained references.
// Source construction is total for n<=16 with at most 136+16 copies.
// Bind its data separately so lengths and codes never specialize the loop.
function compileWideMap(source,wire,target){
  const {out,codes,rhs,at,src}=mapShape(source,wire,target,16);
  const argument=Buffer.alloc(80);
  argument.writeUInt32LE(codes.length);
  codes.forEach((v,i)=>argument.writeInt32LE(v,4+4*i));
  require('./form-wide-layout').decodeSixteen(source,src,src,argument);
  const bytes=[],labels=new Map(),branches=[];
  const emit=h=>bytes.push(...Buffer.from(h,'hex'));
  const imm=n=>bytes.push(n&255,n>>>8&255,n>>>16&255,n>>>24);
  const mark=name=>labels.set(name,bytes.length);
  function jump(op,name){emit(op);branches.push([bytes.length,name]);bytes.push(0);}
  function guard(){emit('3b4c2408');jump('72','limit');}
  function fault(tag){emit('b8');imm(tag<<16);emit('0344240848c1e020c3');}
  // Zero all 20 output words, including padding. R9D ends at zero.
  emit('33c041b914000000');
  mark('clear');emit('41ffc943890488');jump('75','clear');
  emit('833a10');jump('76','valid');
  emit('b8ffffffffc3'); // reserved ABI refusal, never a source fault
  mark('valid');
  emit('6b020383c00389442408');guard(); // 3 + 3*length
  mark('next');emit('443b0a');jump('73','done');
  emit('8344240804');guard();
  emit('428b448a04'); // input[index]
  if(rhs[0]==='const'){emit('41ba');imm(rhs[2]);emit('412bc2');}
  else emit('412bc1');
  jump('70','overflow');
  emit('438944880441ffc1458908'); // store, then publish new count
  jump('eb','next');
  mark('done');
  if(at){
    emit('ff442408');guard();
    emit('41ba');imm(at[2]);emit('453b10');jump('73','bounds');
    emit('438b449004');
  }else emit('418b00');
  emit('894424108b44240889442414488b442410c3'); // pack result and cost
  mark('limit');emit('b80000030003c148c1e020c3');
  mark('overflow');fault(1);
  if(at){mark('bounds');fault(4);}
  for(const [p,label] of branches){
    const d=labels.get(label)-p-1;
    if(!Number.isInteger(d)||d< -128||d>127)throw Error('Wide map branch');
    bytes[p]=d&255;
  }
  return {type:out,object:coff(bytes),argument};
}

// ModuleInput1 block reader. Only the reachable closed expression and
// its exact readNext callback can run. The source chooses no addresses.
function readerShape(source,wire,target,digits,combine=false){
  if(target!=='windows-x64')throw Error('Unsupported target');
  const {plan}=require('./form-wide-layout').inputLayout(source,wire);
  const [version,,functions]=JSON.parse(wire),[layout,rows]=JSON.parse(plan);
  function check(ok){if(!ok)throw Error('Unsupported Win64 byte block');}
  const same=(a,b)=>check(JSON.stringify(a)===JSON.stringify(b));
  check(version==='ModuleInput1'&&layout==='InputSlots1');
  const [,,root]=functions.at(-1);
  check(root[0]===(combine?'field':'size'));
  const call=root[3][0];
  if(combine)check(call[0]==='call'&&call[3].length===2);
  const receiver=combine?call[3][1]:call;
  if(digits)check(receiver[0]==='map'&&receiver[3][0][0]==='filter');
  const projection=digits?receiver[3][0][3][0]:receiver;
  check(projection[0]==='field');
  const collection=projection[1],repeat=projection[3][0];
  check(repeat[0]==='repeat');
  const [,batch,id,[count,seed]]=repeat;
  const types=new Map(rows),fields=types.get(batch),[item,cap,base,offsets]=types.get(collection);
  check(fields.length===2&&cap===16&&base===0&&offsets.length===16&&
    offsets.every((n,i)=>n===4*(i+1)));
  same(fields.map(f=>f.slice(1)),[['Int',0,4],[collection,16,80]]);
  same(types.get(item).map(f=>f.slice(1)),[['Int',0,4]]);
  const int=x=>['const','Int',x,[]],input=['input','Bytes',null,[]];
  const construct=(t,...args)=>['construct',t,null,args];
  const field=(t,i,x)=>['field',t,[batch,i],[x]];
  const param=['param',batch,0,[]],pos=field('Int',0,param);
  const byte=['byte','Int',null,[input,pos]];
  const push=['push',collection,collection,[field(collection,1,param),construct(item,byte)]];
  same(functions[id],[[batch,'Int'],batch,construct(batch,['add','Int',null,[pos,int(1)]],push)]);
  same(projection,field(collection,1,repeat));
  if(!digits)same(functions.at(-1),[[],'Int',['size','Int',collection,[projection]]]);
  check(seed[0]==='construct'&&seed[3][0][0]==='const');
  const start=seed[3][0][2],dynamic=count[0]==='length';
  same(seed,construct(batch,int(start),['empty',collection,null,[]]));
  if(dynamic)same(count,['length','Int',null,[input]]);
  else {same(count,int(count[2]));check(count[2]>=0&&count[2]<=17);}
  if(digits){
    check(start===0&&dynamic);
    const values=receiver[1],filter=receiver[3][0],digit=filter[2][1],value=receiver[2][1];
    same(types.get(values),['Int',16,0,offsets]);
    same(filter,['filter',collection,[collection,digit],[projection]]);
    same(receiver,['map',values,[collection,value],[filter]]);
    if(!combine)same(functions.at(-1),[[],'Int',['size','Int',values,[receiver]]]);
    // Match both linked calls, including the short lower-bound arm.
    const code=['field','Int',[item,0],[['param',item,0,[]]]];
    const ascii=functions[digit][2][2],range=functions[ascii][2][2];
    const arg=i=>['param','Int',i,[]],lt=i=>['lt','Bool',null,[arg(0),arg(i)]];
    same(functions[digit],[[item,'Int'],'Bool',['call','Bool',ascii,[code]]]);
    same(functions[ascii],[['Int'],'Bool',['call','Bool',range,[arg(0),int(48),int(58)]]]);
    same(functions[range],[['Int','Int','Int'],'Bool',
      ['if','Bool',null,[lt(1),['const','Bool',0,[]],lt(2)]]]);
    same(functions[value],[[item,'Int'],'Int',['sub','Int',null,[code,int(48)]]]);
    if(combine){
      const stats=call[1],lane=root[2][1],old=call[3][0];
      check(lane===0||lane===1);
      same(types.get(stats).map(f=>f.slice(1)),[['Int',0,4],['Int',4,4]]);
      check(old[0]==='construct'&&old[3].every(x=>x[0]==='const'));
      const [initialCount,initialSum]=old[3].map(x=>x[2]);
      same(old,construct(stats,int(initialCount),int(initialSum)));
      const get=(i,x)=>['field','Int',[stats,i],[x]];
      same(functions.at(-1),[[],'Int',get(lane,['call',stats,call[2],[old,receiver]])]);
      const fn=functions[call[2]],fold=fn[2][3][1];
      check(fold[0]==='fold');
      const plus=fold[2][1],vs=['param',values,1,[]],prior=['param',stats,0,[]];
      const add=(x,y)=>['add','Int',null,[x,y]];
      same(functions[plus],[['Int','Int','Int'],'Int',add(arg(0),arg(1))]);
      same(fn,[[stats,values],stats,construct(stats,
        add(get(0,prior),['size','Int',values,[vs]]),
        ['fold','Int',[values,plus],[vs,get(1,prior)]])]);
      return {lane,initialCount,initialSum};
    }
  }
  return {dynamic,count,start};
}
function compileByteBlock(source,wire,target){
  const {dynamic,count,start}=readerShape(source,wire,target,false);
  // Up to 16 successful pushes charge 136 copies. Any further attempt
  // faults before publication. No Batch alias or position escapes.
  const bytes=[],labels=new Map(),branches=[];
  const emit=h=>bytes.push(...Buffer.from(h,'hex'));
  const imm=n=>bytes.push(n&255,n>>>8&255,n>>>16&255,n>>>24);
  const mark=k=>labels.set(k,bytes.length);
  function jump(op,k){emit(op);branches.push([bytes.length,k]);bytes.push(0);}
  function charge(n){emit('83442408');bytes.push(n);emit('3b4c2408');jump('72','limit');}
  // RDX points to a trusted 264-byte copy, R8 to a distinct 80-byte slot.
  emit('33c041b914000000');
  mark('clear');emit('41ffc943890488');jump('75','clear');
  emit('833a01');jump('75','invalid');
  emit('448b5a044181fb00010000');jump('77','invalid');
  emit('418bc3');
  mark('padding');emit('3d00010000');jump('73','valid');
  emit('807c020800');jump('75','invalid');emit('ffc0');jump('eb','padding');
  mark('invalid');emit('b8ffffffffc3');
  mark('valid');
  if(!dynamic){emit('41bb');imm(count[2]);}
  emit('41ba');imm(start);
  emit('c7442408');imm(dynamic?8:7);
  emit('3b4c2408');jump('73','loop');
  mark('limit');emit('b80000030003c148c1e020c3');
  mark('loop');emit('453bcb');jump('73','success');
  charge(5);emit('418bc283c001');jump('70','overflow');
  charge(8);emit('443b5204');jump('73','bounds');
  emit('420fb64412084183f910');jump('73','capacity');
  emit('438944880441ffc145890841ffc2');jump('eb','loop');
  mark('success');emit('44894c24108b44240889442414488b442410c3');
  for(const [name,tag] of [['overflow',1],['bounds',4],['capacity',5]]){
    mark(name);emit('b8');imm(tag<<16);emit('0344240848c1e020c3');
  }
  for(const [p,key] of branches){
    const d=labels.get(key)-p-1;
    if(!Number.isInteger(d)||d< -128||d>127)throw Error('Byte block branch');
    bytes[p]=d&255;
  }
  return {type:'Int',object:coff(bytes)};
}

// One owned frame and two independent 80-byte outputs. With start=0
// and n=length, all indices up to and including the first excess push
// are in range. There is no escape of the raw Samples. Their immutable
// bytes stay in the input frame until filtering completes.
function compileDigitMap(source,wire,target){
  readerShape(source,wire,target,true);
  return encodeDigitMap(0);
}
function encodeDigitMap(extra){
  // A combine projection visits field, call and the three seed nodes
  // instead of the single terminal size before reaching map.
  const bytes=[],labels=new Map(),branches=[];
  const emit=h=>bytes.push(...Buffer.from(h,'hex'));
  const mark=k=>labels.set(k,bytes.length);
  function jump(op,k){emit(op);branches.push([bytes.length,k]);bytes.push(0);}
  function charge(n){emit('83442408');bytes.push(n);emit('3b4c2408');jump('72','limit');}
  emit('33c041ba14000000');
  mark('clear');emit('41ffca4389049043890491');jump('75','clear');
  emit('833a01');jump('75','invalid');
  emit('8b42043d00010000');jump('77','invalid');
  mark('padding');emit('3d00010000');jump('73','valid');
  emit('807c020800');jump('75','invalid');emit('ffc0');jump('eb','padding');
  mark('invalid');emit('b8ffffffffc3');
  // 10 + extra prefix visits and 13 per iteration. At n>16 the reader
  // must return Capacity at visit 231 + extra before either callback runs.
  mark('valid');emit('837a0410');jump('76','read');
  emit('81f9');bytes.push(231+extra,0,0,0);jump('72','limit');
  emit('b8');bytes.push(231+extra);emit('00050048c1e020c3');
  mark('read');emit('6b42040d83c0');bytes.push(10+extra);emit('894424083b4c2408');jump('73','filter');
  mark('limit');emit('b80000030003c148c1e020c3');
  mark('filter');emit('443b5204');jump('73','filtered');
  charge(12);emit('420fb644120883f830');jump('72','next');
  charge(2);emit('83f83a');jump('73','next');
  emit('458b19438944990441ff01');
  mark('next');emit('41ffc2');jump('eb','filter');
  // Each surviving code is in [48,57]. The exact subtraction cannot
  // overflow. No map callback is evaluated before the last filter.
  mark('filtered');emit('41ba00000000');
  mark('map');emit('453b11');jump('73','done');
  charge(4);emit('438b44910483e830438944900441ffc2458910');jump('eb','map');
  mark('done');emit('44895424108b44240889442414488b442410c3');
  for(const [p,key] of branches){
    const d=labels.get(key)-p-1;
    if(!Number.isInteger(d)||d< -128||d>127)throw Error('Digit map branch');
    bytes[p]=d&255;
  }
  return {type:'Int',object:coff(bytes)};
}

// Two private leaves. The fixed caller forwards only a successful map's
// read-only Values in RDX, its visit count in R8D and original fuel in ECX.
function compileCombine(source,wire,target){
  const {lane,initialCount,initialSum}=readerShape(source,wire,target,true,true);
  const bytes=[],labels=new Map(),branches=[];
  const emit=h=>bytes.push(...Buffer.from(h,'hex'));
  const imm=n=>bytes.push(n&255,n>>>8&255,n>>>16&255,n>>>24);
  const mark=k=>labels.set(k,bytes.length);
  function jump(op,k){emit(op);branches.push([bytes.length,k]);bytes.push(0);}
  function charge(n){emit('83442408');bytes.push(n);emit('3b4c2408');jump('72','limit');}
  emit('833a10');jump('77','invalid');
  emit('4183f80e');jump('72','invalid');
  emit('4181f8fe010000');jump('77','invalid'); // 14..510 map visits
  emit('44894424083b4c2408');jump('72','invalid');
  charge(6); // Stats, checked count addition, old.count and vs.size()
  emit('41b9');imm(initialCount);emit('44030a');jump('70','overflow');
  charge(4); // fold, Values, old.sum
  emit('41ba');imm(initialSum);
  emit('41bb00000000');
  mark('loop');emit('443b1a');jump('73','done');
  charge(3); // plus: checked addition of two parameters
  emit('4603549a04');jump('70','overflow');
  emit('41ffc3');jump('eb','loop');
  // Projection is delayed until BOTH fields have succeeded.
  mark('done');emit(lane?'4489542410':'44894c2410');
  emit('8b44240889442414488b442410c3');
  mark('invalid');emit('b8ffffffffc3');
  mark('limit');emit('b80000030003c148c1e020c3');
  mark('overflow');emit('b8000001000344240848c1e020c3');
  for(const [p,key] of branches){
    const d=labels.get(key)-p-1;
    if(!Number.isInteger(d)||d< -128||d>127)throw Error('Combine branch');
    bytes[p]=d&255;
  }
  return {...encodeDigitMap(4),foldObject:coff(bytes,true)};
}

// The bounded scan is total on a valid frame, except for fuel. Verify
// the entire reachable graph, including both libraries and the zero
// seed, before using that stronger condition. Names are immaterial.
function scanProjection(source,wire,text=false,fuse=false){
  const wide=require('./form-wide-layout');
  const {plan}=(text?wide.textLayout:wide.inputLayout)(source,wire);
  const [version,defs,fn]=JSON.parse(wire),[slots,rows]=JSON.parse(plan);
  const check=ok=>{if(!ok)throw Error('Unsupported Win64 scan');};
  const same=(x,y)=>check(JSON.stringify(x)===JSON.stringify(y));
  check(defs.length===5);
  if(text)check(version==='ModuleText1'&&slots==='TextSlots1'&&(fn.length===15||fn.length===13));
  else check(version==='ModuleInput1'&&slots==='InputSlots1'&&fn.length===13);
  const [sample,samples,values,batch,stats]=defs.map(d=>d[0]);
  const types=new Map(rows),I='Int',B='Bool',offsets=Array.from({length:16},(_,i)=>4*i+4);
  same(types.get(sample).map(x=>x.slice(1)),[[I,0,4]]);
  same(types.get(samples),[sample,16,0,offsets]);
  same(types.get(values),[I,16,0,offsets]);
  same(types.get(batch).map(x=>x.slice(1)),[[I,0,4],[samples,16,80]]);
  same(types.get(stats).map(x=>x.slice(1)),[[I,0,4],[I,4,4]]);
  const lane=text?0:fn[11][2][2]?.[1];
  check(lane===0||lane===1);
  const p=(i,t=I)=>['param',t,i,[]],num=n=>['const',I,n,[]];
  const field=(x,i,t=I)=>['field',t,[x[1],i],[x]];
  const make=(t,...xs)=>['construct',t,null,xs],call=(t,i,...xs)=>['call',t,i,xs];
  const op=(name,a,b)=>[name,name==='lt'?B:I,null,[a,b]];
  const add=(a,b)=>op('add',a,b),times16=x=>op('mul',x,num(16));
  const input=['input','Bytes',null,[]],code=field(p(0,sample),0);
  const pos=field(p(0,batch),0),items=field(p(0,batch),1,samples);
  const pushed=['push',samples,samples,[items,make(sample,['byte',I,null,[input,pos]])]];
  const old=p(0,stats),vs=p(1,values);
  const count=add(field(old,0),['size',I,values,[vs]]);
  const sum=['fold',I,[values,5],[vs,field(old,1)]];
  const seed=make(batch,p(1),['empty',samples,null,[]]);
  const raw=field(['repeat',batch,2,[p(2),seed]],1,samples);
  const mapped=['map',values,[samples,4],[['filter',samples,[samples,3],[raw]]]];
  const blocks=['repeat',stats,8,[p(1),make(stats,num(0),num(0))]];
  // Only a verified in-range predicate followed by normalization to
  // zero and addition can use the packed delta. Match the complete IR
  // below, including the same lower constant in both callbacks.
  const lo=fuse?fn[1][2][3]?.[1]?.[2]:48,hi=fuse?fn[1][2][3]?.[2]?.[2]:58;
  check(Number.isInteger(lo)&&Number.isInteger(hi)&&lo>=0&&hi<=255&&hi>lo&&hi-lo<=16);
  const range=fuse?{lo,hi}:null;
  same(fn.slice(0,11),[
    [[I,I,I],B,['if',B,null,[op('lt',p(0),p(1)),['const',B,0,[]],op('lt',p(0),p(2))]]],
    [[I],B,call(B,0,p(0),num(lo),num(hi))],
    [[batch,I],batch,make(batch,add(pos,num(1)),pushed)],
    [[sample,I],B,call(B,1,code)],
    [[sample,I],I,op('sub',code,num(lo))],
    [[I,I,I],I,add(p(0),p(1))],
    [[stats,values],stats,make(stats,count,sum)],
    [[stats,I,I],stats,call(stats,6,old,mapped)],
    [[stats,I],stats,call(stats,7,old,times16(p(1)),num(16))],
    [[I,I,I],stats,call(stats,7,blocks,p(2),op('sub',p(0),p(2)))],
    [[I,I],stats,call(stats,9,p(0),p(1),times16(p(1)))]
  ]);
  if(text){
    const S='String',format=fn[11][2],report=p(1,stats);
    same(fn[11],[[I,I,I],S,format]);
    check(format[0]==='string'&&format[1]===S);
    if(fn.length===15){
      same(format,['string',S,['62797465733d','206469676974733d','20646967697453756d3d',''],[p(0),p(1),p(2)]]);
      same(fn.slice(12),[
        [[I,stats],S,call(S,11,p(0),field(report,0),field(report,1))],
        [[I],S,call(S,12,p(0),call(stats,10,p(0),op('div',p(0),num(16))))],
        [[],S,call(S,13,['length',I,null,[input]])]
      ]);
      return {format,range};
    }
    check(!fuse);
    const args=fn[12][2][3];
    check(args.length===3);
    same(fn[12],[[],S,call(S,11,...args)]);
    return {format,args};
  }
  same(fn.slice(11),[
    [[I],I,field(call(stats,10,p(0),op('div',p(0),num(16))),lane)],
    [[],I,call(I,11,['length',I,null,[input]])]
  ]);
  return {lane,range};
}

function compileScan(source,wire,target){
  if(target!=='windows-x64')throw Error('Unsupported target');
  return encodeScan(scanProjection(source,wire).lane,false);
}
function compileFusedScan(source,wire,target){
  if(target!=='windows-x64')throw Error('Unsupported target');
  const {lane,range}=scanProjection(source,wire,false,true);
  return encodeScan(lane,false,range);
}
function compileWordScan(source,wire,target){
  if(target!=='windows-x64')throw Error('Unsupported target');
  const {lane,range}=scanProjection(source,wire,false,true);
  return encodeScan(lane,false,range,true);
}
function encodeScan(lane,text,range=null,words=false){
  const bytes=[],labels=new Map(),branches=[];
  const emit=h=>bytes.push(...Buffer.from(h,'hex'));
  const mark=k=>labels.set(k,bytes.length);
  function jump(op,k,width=1){
    emit(op);branches.push([bytes.length,k,width]);
    for(let i=0;i<width;i++)bytes.push(0);
  }
  // Validate the owned 264-byte frame before any trace write.
  emit('833a01');jump('75','invalid');emit('8b4204');
  if(words){
    // Unsigned n <= 256 before the first load. Peel only padding bytes
    // to the next multiple of 8. Since 256 is a multiple of 8, the last
    // possible word begins at 248 and ends at frame offset 263.
    emit('3d00010000');jump('77','invalid');jump('74','valid');
    mark('peel');emit('a807');jump('74','word');
    emit('807c020800');jump('75','invalid');emit('ffc0');jump('eb','peel');
    mark('word');emit('3d00010000');jump('74','valid');
    emit('48837c020800');jump('75','invalid');emit('83c008');jump('eb','word');
  }else{
    mark('padding');emit('3d00010000');jump('77','invalid');jump('74','valid');
    emit('807c020800');jump('75','invalid');emit('ffc0');jump('eb','padding');
  }
  mark('invalid');emit('b8ffffffffc3');
  // Home area: fuel, tail flag, Stats pair, 16 private bytes.
  mark('valid');emit('894c240833c08944240c4889442410448bd041b9');bytes.push(text?22:21,0,0,0);
  mark('block');emit('458d5a10443b5a04');jump('77','tail');
  emit('4181c1aa010000');jump('eb','filter'); // 26 + 25*16
  mark('tail');emit('ff44240c448b5a04418bc383e00f6bc01983c0184403c8'); // 24 + 25*(n%16)
  mark('filter');emit('33c9');
  if(range){
    // ECX holds 256*count + sum for this block only. With at most
    // 16 lanes in [0,15], sum <= 240 cannot carry into count.
    const {lo,hi}=range;
    emit('453bd3');jump('73','charge');
    mark('read');emit('420fb64412083c');bytes.push(lo);jump('72','advance');
    emit('4183c1023c');bytes.push(hi);jump('73','advance');
    // Four map and three fold visits per accepted byte.
    emit('4183c107');
    const bias=256-lo;
    if(bias<=127){emit('8d4c01');bytes.push(bias);}
    else{emit('8d8c01');bytes.push(bias&255,bias>>8,0,0);}
    mark('advance');emit('41ffc2453bd3');jump('72','read');
    // No externally visible state or carried pair changes on Limit.
    mark('charge');emit('443b4c2408');jump('77','limit');
    emit('0fb6c1c1e908014c241001442414');
  }else{
    mark('read');emit('453bd3');jump('73','charge');
    emit('420fb64412083c30');jump('72','advance');
    emit('4183c1023c3a');jump('73','advance');
    emit('88440c18ffc1');
    mark('advance');emit('41ffc2');jump('eb','read');
    // Extra two visits per byte >=48, four map and three fold visits
    // per digit. Only a completed block may change the carried state.
    mark('charge');emit('6bc1074403c8443b4c2408');jump('77','limit');
    emit('4533db');
    mark('map');emit('443bd9');jump('73','count');
    emit('42806c1c183041ffc3');jump('eb','map');
    mark('count');emit('014c24104533db');
    mark('fold');emit('443bd9');jump('73','publish');
    emit('420fb6441c180144241441ffc3');jump('eb','fold');
  }
  // At most 16 full blocks plus the mandatory tail. Each snapshot
  // remains detached. Count <=256, sum <=3840, scan visits <=9166.
  mark('publish');emit('488b4424104989004983c008837c240c00');
  if(range)jump('74','block');else jump('0f84','block',4);
  emit('8b4424');bytes.push(16+4*lane);emit('49c1e120490bc1c3');
  mark('limit');emit('b8000003000344240848c1e020c3');
  for(const [p,k,width] of branches){
    const d=labels.get(k)-p-width;
    if(!Number.isInteger(d)||(width===1&&(d< -128||d>127)))throw Error('Scan branch');
    for(let i=0;i<width;i++)bytes[p+i]=(d>>>(i*8))&255;
  }
  return {type:'Int',object:coff(bytes)};
}

// The only literal test entries are three scalar arguments to a bounded
// format. Verify even unselected arguments. Preserve the first checked
// fault and the visits before it, including the entry call.
function literalText(args,holes){
  let visits=1,tag=0;
  const values=[];
  for(const [op,type,v,xs] of args){
    const literal=op==='const';
    if(type!=='Int'||(!literal&&(!['add','div'].includes(op)||xs.length!==2||
      xs.some(x=>x[0]!=='const'||x[1]!=='Int'))))throw Error('Unsupported text argument');
    if(tag){values.push(0);continue;}
    visits+=literal?1:3;
    let n=v;
    if(!literal){
      const [a,b]=xs.map(x=>x[2]);
      if(op==='div'&&b===0)tag=2;
      else n=op==='add'?a+b:Math.trunc(a/b);
      if(!tag&&(n< -2147483648||n>2147483647))tag=1;
    }
    values.push(tag?0:n);
  }
  if(!tag)visits+=1+holes;
  const bytes=[0x83,0xf9,visits,...Buffer.from('730cb80000030003c148c1e020c3b8','hex'),
    visits,0,tag,0,...Buffer.from('48c1e020c3','hex')];
  return {object:coff(bytes),values};
}

function compileStatistics(source,wire,target){
  return buildStatistics(source,wire,target,false);
}
function compileFusedStatistics(source,wire,target){
  return buildStatistics(source,wire,target,true);
}
function compileWordStatistics(source,wire,target){
  return buildStatistics(source,wire,target,true,true);
}
function buildStatistics(source,wire,target,fuse,words=false){
  if(target!=='windows-x64')throw Error('Unsupported target');
  const {format,args,range}=scanProjection(source,wire,true,fuse);
  const [,,parts,holes]=format,tokens=[];
  if(parts.length!==holes.length+1||holes.length>3)throw Error('Unsupported template');
  for(const [i,hex] of parts.entries()){
    const literal=Buffer.from(hex,'hex');
    if(literal.toString('hex')!==hex||!Buffer.from(literal.toString('utf8')).equals(literal))
      throw Error('Invalid UTF-8');
    tokens.push(...literal);
    if(i<holes.length){
      const [op,t,k]=holes[i];
      if(op!=='param'||t!=='Int'||![0,1,2].includes(k))throw Error('Unsupported interpolation');
      tokens.push(252+k); // never a valid UTF-8 byte
    }
  }
  if(tokens.length+10*holes.length>64)throw Error('Text capacity');
  const template=Buffer.alloc(65,255);
  template.set(tokens);
  const first=args?literalText(args,holes.length):encodeScan(0,true,range,words);
  return {...first,type:'String',template,foldObject:encodeFormatter(args?0:10)};
}

// Private leaf: ECX fuel, RDX three i32 fields and packed status,
// R8 owned 80-byte Text1 destination, R9 verified read-only template.
// No payload is observable until return. A short byte budget preserves
// the pre-render spend and clears the complete speculative payload.
function encodeFormatter(extra){
  const bytes=[],labels=new Map(),branches=[];
  const emit=h=>bytes.push(...Buffer.from(h,'hex'));
  const mark=k=>labels.set(k,bytes.length);
  function jump(op,k,width=1){
    emit(op);branches.push([bytes.length,k,width]);
    for(let i=0;i<width;i++)bytes.push(0);
  }
  function room(){emit('4183fa40');jump('73','bad');}
  emit('894c24084889542410448b520c410fb7c241c1ea104585d2');jump('74','charge');
  emit('4181c2ffffff7f');jump('e9','fault',4);
  mark('charge');emit('83c0');bytes.push(extra);emit('3b442408');jump('76','ready');
  emit('8b442408');jump('e9','limit',4);
  mark('ready');emit('498940084533d241bb0a000000');
  mark('read');emit('410fb60149ffc13cff');jump('74','finish');
  emit('3cfc');jump('73','number');
  room();emit('438844101041ffc2');jump('eb','read');
  mark('bad');emit('b8ffffffffc3');
  mark('number');emit('2dfc000000488b5424108b048285c0');jump('79','magnitude');
  room();emit('43c64410102d41ffc2f7d8'); // unsigned magnitude includes 2^31
  mark('magnitude');emit('33c9');
  mark('extract');emit('33d241f7f380c23088540c18ffc185c0');jump('75','extract');
  mark('append');emit('ffc98a440c18');room();emit('438844101041ffc285c9');
  jump('75','append');jump('eb','read');
  mark('finish');emit('418b40084103c23b442408');jump('77','short');
  emit('498940084d8910418bc2');jump('eb','pad');
  mark('short');emit('418b4008');
  mark('limit');emit('41ba02000080');
  mark('fault');emit('4d89104989400833c0');
  mark('pad');emit('83f840');jump('73','done');
  emit('41c644001000ffc0');jump('eb','pad');
  mark('done');emit('498b00c3');
  for(const [p,k,width] of branches){
    const d=labels.get(k)-p-width;
    if(!Number.isInteger(d)||(width===1&&(d< -128||d>127)))throw Error('Formatter branch');
    for(let i=0;i<width;i++)bytes[p+i]=(d>>>(i*8))&255;
  }
  return coff(bytes,true);
}
module.exports={compileProjection,compileTransfer,compileBoundedMap,compileWideMap,compileByteBlock,compileDigitMap,compileCombine,compileScan,compileStatistics,compileFusedScan,compileFusedStatistics,compileWordScan,compileWordStatistics};
