'use strict';
// Standalone private leaves for the two existing closed transforms.
// Arguments are fuel, a fully admitted owned frame and disjoint scratch.
// No relocations, indirect branches, calls, literal pools or stack accesses.
const ir=require('./form-pair-map8'),native=require('./form-map8-native');
function check(ok){if(!ok)throw Error('Unsupported Darwin pair');}

function intel(source,wire,filter){
  // Preserve the original object. Select Apple's equivalent register
  // direction encodings at known instruction boundaries in a fresh copy.
  const obj=(filter?native.filterWindows:native.compileMap8)(source,wire,'windows-x64');
  const b=Buffer.from(obj.subarray(60,-22));
  function direction(before,after,...positions){
    const src=Buffer.from(before,'hex'),dst=Buffer.from(after,'hex');
    for(const i of positions){
      check(src.length===dst.length && b.subarray(i,i+src.length).equals(src));
      b.set(dst,i);
    }
  }
  direction('33c0','31c0',...filter?[0,202]:[0,177,203]);
  direction('03c1','01c8',filter?100:103);
  direction('453bca','4539d1',...filter?[126]:[129,190,229]);
  direction('4533c9','4531c9',...filter?[131,204]:[134,205]);
  direction('413bcb','4439d9',...filter?[152,197,213]:[151,172,198,214]);
  direction('4103c1','4401c8',filter?162:161);
  direction('490bc3','4c09d8',filter?237:238);
  direction('4103c3','4401d8',filter?246:247);
  // Darwin RDI/RSI/RDX to ECX/RDX/R8. All are caller-saved.
  return Buffer.concat([Buffer.from('4989d04889f289f9','hex'),b]);
}

function silicon(size,filter){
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
  mark('ok');emit(0xaa0480e0,0xd65f03c0);
  mark('limit');emit(0x2a0003e4,0x72a00064,0xd3607c80,0xd65f03c0);
  mark('overflow');emit(0x72a00024,0xd3607c80,0xd65f03c0);
  mark('bad');emit(0x12800000,0xd65f03c0);
  check(words.length===(filter?78:76));
  for(const [at,label,op] of fixups){
    const delta=labels.get(label)-at;
    check(delta && Math.abs(delta)<80);
    const direct=op===0x14000000;
    const mask=direct?0x3ffffff:op===0x36380008?0x3fff:0x7ffff;
    words[at]=op+(delta&mask)*(direct?1:32);
  }
  const code=Buffer.alloc(words.length*4);
  words.forEach((word,i)=>code.writeUInt32LE(word,i*4));
  return code;
}
function compile(source,wire,target,filter){
  (filter?ir.filter8:ir).validate(source,wire);
  if(target==='darwin-x64')return intel(source,wire,filter);
  check(target==='darwin-arm64');
  const size=JSON.stringify(JSON.parse(wire)[1]).length;
  check(size<=188);
  return silicon(size,filter);
}
module.exports={
  map:(s,w,t)=>compile(s,w,t,false),
  filter:(s,w,t)=>compile(s,w,t,true)
};

// A real final ret marks the section as instructions in Apple's assembler.
module.exports.envelope=function(source,wire,target,filter){
  const code=compile(source,wire,target,filter);
  const tail=Buffer.from(target==='darwin-arm64'?'c0035fd6':'c3','hex');
  check(code.subarray(-tail.length).equals(tail));
  return '.text\n.globl _runpair\n_runpair:\n.byte '+Array.from(code.subarray(0,-tail.length)).join(',')+'\nret\n';
};
