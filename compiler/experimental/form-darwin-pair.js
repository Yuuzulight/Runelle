'use strict';
// Standalone private leaves for the closed record operations.
// Arguments are fuel, a fully admitted owned frame and disjoint scratch.
// No relocations, indirect branches, calls, literal pools or stack accesses.
const ir=require('./form-pair-map8'),native=require('./form-map8-native');
function check(ok){if(!ok)throw Error('Unsupported Darwin pair');}

function intel(obj,operation){
  const filter=operation===true;
  // Preserve the original object. Select Apple's equivalent register
  // direction encodings at known instruction boundaries in a fresh copy.
  const b=Buffer.from(obj.subarray(60,-22));
  function direction(before,after,...positions){
    const src=Buffer.from(before,'hex'),dst=Buffer.from(after,'hex');
    for(const i of positions){
      check(src.length===dst.length && b.subarray(i,i+src.length).equals(src));
      b.set(dst,i);
    }
  }
  if(operation==='fold'){
    direction('33c0','31c0',0);
    direction('03c1','01c8',101);
    direction('413bcb','4439d9',124,143,164,192,218);
    direction('4533c9','4531c9',169);
    direction('4533d2','4531d2',172);
    direction('4103c1','4401c8',202);
    direction('4403d0','4101c2',207);
    direction('418bc2','4489d0',228);
    direction('490bc3','4c09d8',235);
    direction('4103c3','4401d8',244);
  }else if(operation==='all'){
    direction('33c0','31c0',0,228);
    direction('03c1','01c8',101);
    direction('413bcb','4439d9',124,143,161,186,197);
    direction('4533c9','4531c9',166);
    direction('490bc3','4c09d8',234);
    direction('4103c3','4401d8',243);
  }else{
    direction('33c0','31c0',...filter?[0,202]:[0,177,203]);
    direction('03c1','01c8',filter?100:103);
    direction('453bca','4539d1',...filter?[126]:[129,190,229]);
    direction('4533c9','4531c9',...filter?[131,204]:[134,205]);
    direction('413bcb','4439d9',...filter?[152,197,213]:[151,172,198,214]);
    direction('4103c1','4401c8',filter?162:161);
    direction('490bc3','4c09d8',filter?237:238);
    direction('4103c3','4401d8',filter?246:247);
  }
  // Darwin RDI/RSI/RDX to ECX/RDX/R8. All are caller-saved.
  return Buffer.concat([Buffer.from('4989d04889f289f9','hex'),b]);
}

// PairInput3 does not admit any. Use a standalone Darwin leaf on the
// checked PairAny8 wire. EDI fuel, RSI owned frame, RDX disjoint scratch.
function intelAny(size){
  const b=[],labels=new Map(),fix=[];
  const emit=hex=>b.push(...Buffer.from(hex,'hex'));
  const mark=name=>labels.set(name,b.length);
  const jump=(op,name)=>{emit(op);fix.push([b.length,name]);b.push(0);};
  const fuel=()=>{emit('4439cf');jump('72','limit');};
  emit('31c0b914000000');
  mark('clear');emit('ffc989048a');jump('75','clear');
  emit('440fb6460b4183f808');jump('77','bad');
  emit('428d04c5');b.push(size+4,0,0,0);
  emit('3b4604');jump('75','bad');
  emit('41b906000000');
  mark('build');emit('4439c1');jump('73','ready');
  emit('488b44ce0c4183c1334885c0');jump('79','copy');
  emit('4183c102');
  mark('copy');fuel();emit('488944ca08ffc1890a');jump('eb','build');
  mark('bad');emit('b8ffffffffc3');
  mark('ready');fuel();emit('31c9');
  mark('test');emit('4439c1');jump('73','no');
  emit('837cca0800');jump('74','off');
  emit('4183c109');fuel();
  emit('8b44ca0c01c8');jump('70','overflow');jump('7f','yes');jump('eb','next');
  mark('off');emit('4183c104');fuel();
  mark('next');emit('ffc1');jump('eb','test');
  mark('no');emit('31c0');jump('eb','done');
  mark('yes');emit('b801000000');
  mark('done');emit('49c1e1204c09c8c3');
  mark('limit');emit('b80000030001f848c1e020c3');
  mark('overflow');emit('b8000001004401c848c1e020c3');
  for(const [at,label] of fix){
    const delta=labels.get(label)-at-1;
    check(delta>=-128 && delta<=127);
    b[at]=delta&255;
  }
  check(b.length===184);
  return Buffer.from(b);
}

function silicon(size,operation){
  const any=operation==='any',all=operation==='all',fold=operation==='fold',filter=operation===true;
  const words=[],labels=new Map(),fixups=[];
  const emit=(...codes)=>words.push(...codes);
  const mark=label=>labels.set(label,words.length);
  function jump(label,opcode=0x14000000){
    fixups.push([words.length,label,opcode]);
    emit(0);
  }
  function charge(n){
    check(n>=1 && n<=9);
    emit(0x11000084+n*1024,0x6b04001f); // add w4,w4,#n; cmp w0,w4
    jump('limit',0x54000003);
  }
  // x0 fuel (low word only), x1 frame, x2 output. Clear 5 pairs.
  for(let i=0;i<5;i++)emit(0xa9007c5f+i*65536);
  emit(0x39402c23,0x7100207f);jump('bad',0x54000008);
  emit(0xb9400424,0x531d7065,0x110000a5+(size+4)*1024,0x6b05009f);
  jump('bad',0x54000001);
  if(any||all||fold){
    // Eager copy before callback evaluation. The sign of the high
    // lane adds two visits. Publish each complete row only after charging.
    emit(0x528000c4,0x91003025,0x9100204a,0x52800006);
    mark('copy');emit(0x6b0300df);jump('ready',0x54000002);
    emit(0xf86678a7,0x1100cc84);jump('positive',0xb6f80007);
    emit(0x11000884);
    mark('positive');emit(0x6b04001f);jump('limit',0x54000003);
    emit(0xf8267947,0x110004c6,0xb9000046);jump('copy');
    mark('ready');
    if(fold||any){
      if(fold)charge(1); // only fold visits a seed
      else{emit(0x6b04001f);jump('limit',0x54000003);}
      emit(0x52800006,0x52800007); // w6 index, w7 total
      mark('row');emit(0x6b0300df);jump('ok',0x54000002);
      emit(0x8b060d48,0xb9400109);jump('inactive',0x34000009);
      charge(9);
      // Check overflow before using the signed flags for a match.
      emit(0xb9400509,0x2b060129);jump('overflow',0x54000006);
      if(any)jump('yes',0x5400000c);
      else{emit(0x2b0900e7);jump('overflow',0x54000006);}
      jump('advance');
      mark('inactive');charge(4);
      mark('advance');emit(0x110004c6);jump('row');
      if(any){mark('yes');emit(0x52800027);}
    }else{
      emit(0x6b04001f);jump('limit',0x54000003);
      emit(0x52800006);
      mark('test');emit(0x6b0300df);jump('yes',0x54000002);
      emit(0x8b060d47,0xb94000e8);jump('inactive',0x34000008);
      charge(9);
      // ARM sdiv does not trap for zero. Check explicitly after all visits.
      emit(0xb94004e8);jump('division',0x34000008);
      emit(0x52800549,0x1ac80d28,0x7100011f);jump('no',0x5400000d);
      emit(0x110004c6);jump('test');
      mark('inactive');charge(4);
      mark('no');emit(0x52800007);jump('ok');
      mark('yes');emit(0x52800027);
    }
  }else{
    // w3 count, w4 visits, x5 first record, w6 index.
    emit(0x528000e4,0x91003025,0x52800006);
    mark('build');emit(0x6b0300df);jump('start',0x54000002);
    emit(0x8b060ca7,0x39401ce8,0x1100cc84);
    jump('positive',0x36380008);
    emit(0x11000884);
    mark('positive');emit(0x110004c6);jump('build');
    // w9 committed length, x10 first scratch slot.
    mark('start');emit(0x52800006,0x52800009,0x9100204a);
    mark('row');emit(0x6b0300df);jump('seed',0x54000002);
    emit(0x8b060ca7,0xb94000e8);jump('off',0x34000008);
    charge(filter?9:7);
    emit(0xb94004e8,0x2b060108);jump('overflow',0x54000006);
    if(filter){jump('next',0x5400000d);emit(0xf94000e8);}
    jump('store');
    mark('off');charge(4);
    if(filter)jump('next');else emit(0x52800008);
    mark('store');emit(0xf8297948,0x11000529,0xb9000049);
    mark('next');emit(0x110004c6);jump('row');
    mark('seed');charge(1);emit(0x52800006,0x52800007);
    mark('fold');emit(0x6b0900df);jump('ok',0x54000002);
    charge(filter?4:3);
    emit(0x8b060d48,filter?0xb9400508:0xb9400108,0x2b0800e7);
    jump('overflow',0x54000006);
    emit(0x110004c6);jump('fold');
  }
  mark('ok');emit(0xaa0480e0,0xd65f03c0);
  mark('limit');emit(0x2a0003e4,0x72a00064,0xd3607c80,0xd65f03c0);
  mark(all?'division':'overflow');emit(all?0x72a00044:0x72a00024,0xd3607c80,0xd65f03c0);
  mark('bad');emit(0x12800000,0xd65f03c0);
  check(words.length===(any?63:all?65:fold?64:filter?78:76));
  for(const [at,label,op] of fixups){
    const delta=labels.get(label)-at;
    check(delta && Math.abs(delta)<80);
    const direct=op===0x14000000;
    const mask=direct?0x3ffffff:(op===0x36380008||op===0xb6f80007)?0x3fff:0x7ffff;
    words[at]=op+(delta&mask)*(direct?1:32);
  }
  const code=Buffer.alloc(words.length*4);
  words.forEach((word,i)=>code.writeUInt32LE(word,i*4));
  return code;
}
function compile(source,wire,target,operation){
  const filter=operation===true;
  check(target==='darwin-arm64'||target==='darwin-x64');
  if(operation==='any'){
    ir.any8.validate(source,wire);
  }else if(operation==='all'||operation==='fold'){
    // Reuse the exact checked PairInput3 operation gate on both CPUs.
    // Only the Intel adapter uses the resulting instruction bytes.
    const gate=require('./form-win64-pair');
    const checked=(operation==='all'?gate.compileAll:gate.compile)(source,wire,'windows-x64');
    if(target==='darwin-x64')return intel(checked,operation);
  }else{
    check(typeof operation==='boolean');
    (filter?ir.filter8:ir).validate(source,wire);
    if(target==='darwin-x64'){
      const obj=(filter?native.filterWindows:native.compileMap8)(source,wire,'windows-x64');
      return intel(obj,filter);
    }
  }
  const size=JSON.stringify(JSON.parse(wire)[1]).length;
  check(size<=188);
  if(operation==='any'&&target==='darwin-x64')return intelAny(size);
  return silicon(size,operation);
}
module.exports={
  any:(s,w,t)=>compile(s,w,t,'any'),
  fold:(s,w,t)=>compile(s,w,t,'fold'),
  all:(s,w,t)=>compile(s,w,t,'all'),
  map:(s,w,t)=>compile(s,w,t,false),
  filter:(s,w,t)=>compile(s,w,t,true)
};

// A real final ret marks the section as instructions in Apple's assembler.
module.exports.envelope=function(source,wire,target,operation){
  const code=compile(source,wire,target,operation);
  const tail=Buffer.from(target==='darwin-arm64'?'c0035fd6':'c3','hex');
  check(code.subarray(-tail.length).equals(tail));
  return '.text\n.globl _runpair\n_runpair:\n.byte '+Array.from(code.subarray(0,-tail.length)).join(',')+'\nret\n';
};
