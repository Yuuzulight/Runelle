'use strict';
const profiles=require('./form-pair-map8');
function check(ok){if(!ok)throw Error('Unsupported PairMap8 encoding');}

// Private leaf, reached only after host admission of the full descriptor,
// canonical flags and frame. Same machine instructions on both targets.
function leaf(source,wire,filter){
  (filter?profiles.filter8:profiles).validate(source,wire);
  const size=JSON.stringify(JSON.parse(wire)[1]).length;
  // ECX fuel, RDX owned frame, R8 disjoint 80-byte output. No calls.
  const b=[],labels=new Map(),fix=[];
  const emit=hex=>b.push(...Buffer.from(hex,'hex'));
  const mark=name=>labels.set(name,b.length);
  const jump=(op,name)=>{emit(op);fix.push([b.length,name]);b.push(0);};
  emit('33c041b914000000');
  mark('clear');emit('41ffc943890488');jump('75','clear');
  emit('833a01');jump('75','bad');
  // Exact size and count imply length <= 4+188+64.
  emit('837a0404');jump('72','bad');
  emit('66817a0803');b.push(size);jump('75','bad');
  emit('807a0a08');jump('75','bad');
  emit('440fb6520b4183fa08');jump('77','bad');
  emit('428d04d5');b.push(size+4,0,0,0);
  emit('3b4204');jump('75','bad');
  mark('tail');
  // With EAX in [4,256], AH is nonzero only at the end of the frame.
  if(filter){emit('84e4');jump('75','valid');}
  else{emit('3d00010000');jump('73','valid');}
  emit('807c020800');jump('75','bad');
  emit('ffc0');jump('eb','tail');
  mark('bad');emit('b8ffffffffc3');
  // Construction is total for admitted rows. Count the selected sign arms
  // before any fallible score or publication, including the zero-row case.
  mark('valid');emit('41bb07000000');jump('eb','testRows');
  mark('limit');emit('b80000030003c148c1e020c3');
  mark('rows');emit('4183c33342807cca1380');jump('72','positive');
  emit('4183c302');
  mark('positive');emit('41ffc1');
  mark('testRows');emit('453bca');jump('72','rows');
  emit('4533c9');jump('eb','testMap');
  if(filter){
    // Inactive rows cannot fault or publish. Carry their four visits to
    // the next active predicate or seed, before any checked addition.
    mark('keep');emit('4183c30442837cca0c00');jump('74','next');
    emit('4183c305413bcb');jump('72','limit');
    emit('428b44ca104103c1');jump('70','overflow');jump('7e','next');
    // Stable compaction of the original Bool/Int pair, never the score.
    emit('418b004e8b54ca0c4d8954c00841ff00');
    mark('next');emit('41ffc1');
    mark('testMap');emit('443a4a0b');jump('72','keep');
  }else{
    mark('score');emit('42837cca0c00');jump('74','off');
    emit('4183c307413bcb');jump('72','limit');
    emit('428b44ca104103c1');jump('70','overflow');jump('eb','store');
    mark('off');emit('4183c304413bcb');jump('72','limit');
    emit('33c0');
    mark('store');emit('438944c80841ffc1458908');
    mark('testMap');emit('453bca');jump('72','score');
  }
  // Eager transform must finish before visiting the fold seed.
  emit('41ffc3413bcb');jump('72','limit');
  emit('33c04533c9');jump('eb','testSum');
  mark('sum');emit(filter?'4183c304413bcb':'4183c303413bcb');jump('72','limit');
  emit(filter?'430344c80c':'430344c808');jump('70','overflow');
  emit('41ffc1');
  mark('testSum');emit(filter?'453b08':'453bca');jump('72','sum');
  emit('49c1e320490bc3c3');
  mark('overflow');emit('b8000001004103c348c1e020c3');
  for(const [i,label] of fix){
    const delta=labels.get(label)-i-1;
    check(delta>=-128 && delta<=127); b[i]=delta&255;
  }
  check(b.length===(filter?254:255));
  return Buffer.from(b);
}

function windows(s,w,target,filter){
  if(target!=='windows-x64')throw Error('Unsupported target');
  const b=leaf(s,w,filter);
  const out=Buffer.alloc(82+b.length),sym=60+b.length;
  out.writeUInt32LE(0x18664);out.writeUInt32LE(sym,8);out.writeUInt32LE(1,12);
  out.write('.text',20);out.writeUInt32LE(b.length,36);out.writeUInt32LE(60,40);
  out.writeUInt32LE(0x60500020,56);out.set(b,60);out.write('formleaf',sym);
  out.writeUInt32LE(0x200001,sym+12);out[sym+16]=2;out.writeUInt32LE(4,sym+18);
  return out;
}

function linux(s,w,target,filter){
  if(target!=='linux-x64')throw Error('Unsupported target');
  // SysV by-value frame at entry RSP+8. Reserve shadow[32], scores[80]
  // and alignment[8]. Translate packed scalar/fault into the Slots ABI.
  const adapter=Buffer.from('4883ec78488d9424800000004c8d44242089f9e82a000000'+
    '4883c4784889c248c1ea2081faffff00007614b800000080f7c200000200740383c0020fb7d2c34898c3','hex');
  return elf(Buffer.concat([adapter,leaf(s,w,filter)]));
}
module.exports={
  compileMap8:(s,w,t)=>windows(s,w,t,false),
  compileLinux:(s,w,t)=>linux(s,w,t,false),
  filterWindows:(s,w,t)=>windows(s,w,t,true),
  filterLinux:(s,w,t)=>linux(s,w,t,true)
};

// Same closed ELF envelope as the package-pinned form-native emitter.
function elf(text) {
  const names = '\0.text\0.symtab\0.strtab\0.note.GNU-stack\0execute\0';
  const symbols = 64 + 5 * 64;
  const strings = symbols + 2 * 24;
  const start = Math.ceil((strings + names.length) / 16) * 16;
  const object = Buffer.alloc(start + text.length);
  const half = (at,n) => object.writeUInt16LE(n,at);
  const word = (at,n) => object.writeUInt32LE(n,at);
  const wide = (at,n) => object.writeBigUInt64LE(BigInt(n),at);
  object.write('\x7fELF\x02\x01\x01',0);
  half(16,1); half(18,62); word(20,1); wide(40,64);
  half(52,64); half(58,64); half(60,5); half(62,3);

  function section(i,name,type,flags,offset,size,align) {
    const p = 64 + i * 64;
    word(p,names.indexOf(name)); word(p+4,type); wide(p+8,flags);
    wide(p+24,offset); wide(p+32,size); wide(p+48,align);
  }
  section(1,'.text',1,6,start,text.length,16);
  section(2,'.symtab',2,0,symbols,48,8);
  word(232,3); word(236,1); wide(248,24); // string table, first global, stride
  section(3,'.strtab',3,0,strings,names.length,1);
  section(4,'.note.GNU-stack',1,0,start,0,1);
  word(symbols+24,names.indexOf('execute'));
  object[symbols+28] = 0x12; // global function
  half(symbols+30,1); wide(symbols+40,text.length);
  object.write(names,strings);
  text.copy(object,start);
  return object;
}
