'use strict';
const {pairInput2Layout,pairInput3Layout}=require('./form-wide-layout');

// Closed signed LE reader with V2 map or V3 append and fold/all.
// Nominal names may vary. Verified parameter types and field lanes cannot.
function encode(source,wire,target,all,map=false) {
  if(target!=='windows-x64') throw Error('Unsupported target');
  const {plan}=(map?pairInput2Layout:pairInput3Layout)(source,wire);
  const [version,defs,functions]=JSON.parse(wire);
  const [slots,rows]=JSON.parse(plan);
  const check=ok=>{if(!ok) throw Error('Unsupported Win64 pair operation');};
  check(version===(map?'PairInput2':'PairInput3') && slots===(map?'PairInputSlots2':'PairInputSlots3') &&
    rows[0][1].map(f=>f[1]).join()==='Bool,Int' && rows[1][1][1]===8);
  const [[record],[items],[totals]]=defs;
  const signatures=[[['Int'],'Int'],[['Int'],'Int'],[['Int'],record],
    [[items,'Int'],items],[['Int',record,'Int'],'Int'],[[],'Int']];
  if(map) signatures.splice(3,3,[['Int'],items],[[record,'Int'],'Int'],[[totals],'Int'],[[],'Int']);
  if(all) signatures.splice(4,2,[[record,'Int'],'Bool'],[[],'Bool']);
  check(JSON.stringify(functions.map(([a,b])=>[a,b]))===JSON.stringify(signatures));
  // The previous verifier binds field owners, types and arities. Check
  // every expression and constant, including the high-byte sign branch.
  function shape([op,,key,args]){
    if(op==='param')return 'p'+key;
    if(op==='const')return key;
    const tag=op==='call'?key:op==='repeat'?key:op==='map'||op==='fold'||op==='all'||op==='field'?key[1]:'';
    return [op+tag,...args.map(shape)];
  }
  const byte=at=>['byte',['input'],at];
  const lane=i=>byte(['add','p0',i]);
  const expected=[
    ['if',['lt','p0',128],'p0',['sub','p0',256]],
    ['add',['mul',['call0',lane(3)],16777216],['add',['mul',lane(2),65536],
      ['add',['mul',lane(1),256],byte('p0')]]],
    ['construct',['eq',byte('p0'),1],['call1',['add','p0',4]]],
    ['push','p0',['call2',['add',4,['mul','p1',8]]]],
    ['if',['field0','p1'],['add','p0',['add',['field1','p1'],'p2']],'p0'],
    ['fold4',['repeat3',byte(3),['empty']],0]
  ];
  if(map){
    const one=['push',['empty'],['call2',4]];
    const lengthIs=n=>['eq',['size','p0'],n];
    const at=i=>['at','p0',i];
    expected.splice(3,3,
      ['if',['eq','p0',0],['empty'],['if',['eq','p0',1],one,['push',one,['call2',12]]]],
      ['if',['field0','p0'],['add',['field1','p0'],'p1'],0],
      ['if',lengthIs(0),0,['if',lengthIs(1),at(0),['add',at(0),at(1)]]],
      ['call5',['map4',['call3',byte(3)]]]);
  }
  if(all) expected.splice(4,2,
    ['if',['field0','p0'],['lt',0,['div',42,['field1','p0']]],0],
    ['all4',['repeat3',byte(3),['empty']]]);
  check(JSON.stringify(functions.map(f=>shape(f[2])))===JSON.stringify(expected));
  const size=JSON.stringify(defs).length;
  // Host validates the complete nominal descriptor before dispatch.
  // ECX fuel, RDX owned frame, R8 disjoint 80-byte output. No calls.
  const b=[],labels=new Map(),fix=[];
  const emit=hex=>b.push(...Buffer.from(hex,'hex'));
  const mark=name=>labels.set(name,b.length);
  const jump=(op,name)=>{emit(op);fix.push([b.length,name]);b.push(0);};
  emit('33c041b914000000');
  mark('clear');emit('41ffc943890488');jump('75','clear');
  emit('833a01');jump('75','bad');
  if(map){
    // Fixed two-slot V2 envelope. Host also checks identity, flags and unused slots.
    if(size+20<=127){emit('837a04');b.push(size+20);}
    else{emit('817a04');b.push((size+20)&255,(size+20)>>>8,0,0);}
    jump('75','bad');
    emit('66817a0802');b.push(size);jump('75','bad');
    emit('807a0a02');jump('75','bad');
    emit('440fb6520b4183fa02');jump('77','bad');
    emit('8b4204');
  }else{
    emit('817a0400010000');jump('77','bad');
    emit('837a0404');jump('72','bad');
    emit('66817a0803');b.push(size);jump('75','bad');
    emit('807a0a08');jump('75','bad');
    emit('0fb6420b83f808');jump('77','bad');
    emit('8d04c5');b.push(size+4,0,0,0);
    emit('3b4204');jump('75','bad');
  }
  mark('tail');emit('3d00010000');jump('73','valid');
  emit('807c020800');jump('75','bad');
  emit('ffc0');jump('eb','tail');
  mark('bad');emit('b8ffffffffc3');
  mark('limit');emit('b80000030003c148c1e020c3');
  mark('valid');
  if(map){
    // R10D is the checked row count. Read the sign bytes of live rows
    // to charge the complete total builder before starting eager map.
    emit('41bb110000004585d2');jump('74','finish');
    emit('41bb0f000000');
    mark('rows');emit('4183c32e42807cca1380');jump('72','positive');
    emit('4183c302');
    mark('positive');emit('41ffc1453bca');jump('72','rows');
    emit('4533c9413bcb');jump('72','limit');
    mark('score');emit('42837cca0c00');jump('74','off');
    emit('4183c307413bcb');jump('72','limit');
    emit('428b44ca104103c1');jump('70','overflow');jump('eb','store');
    mark('off');emit('4183c304413bcb');jump('72','limit');
    emit('33c0');
    mark('store');emit('438944c80841ffc1458908453bca');jump('72','score');
    emit('478d5c9309');
    mark('finish');emit('413bcb');jump('72','limit');
    emit('33c04585d2');jump('74','sum');
    emit('418b40084183fa02');jump('72','sum');
    emit('41034010');jump('70','overflow');
    mark('sum');emit('49c1e320490bc3c3');
    mark('overflow');emit('b8000001004103c348c1e020c3');
    return object();
  }
  emit('41bb06000000');
  mark('build');emit('44384a0b');jump('76','seed');
  emit('4183c333413bcb');jump('72','limit');
  emit('4a8b44ca0c4885c0');jump('79','copy');
  emit('4183c302413bcb');jump('72','limit');
  mark('copy');emit('4b8944c80841ffc1458908');jump('eb','build');
  mark('seed');
  if(all){
    // No fold seed visit. The empty case still owes the first six visits.
    emit('413bcb');jump('72','limit');
    emit('4533c9');
    mark('predicate');emit('453b08');jump('73','yes');
    emit('43837cc80800');jump('75','active');
    emit('4183c304413bcb');jump('72','limit');jump('eb','no');
    mark('active');emit('4183c309413bcb');jump('72','limit');
    // For a nonzero signed d, trunc(42/d)>0 iff unsigned(d)<=42.
    // Negative d maps above INT_MAX. Zero faults after all nine visits.
    emit('438b44c80c85c0');jump('74','zero');
    emit('83f82a');jump('77','no');
    emit('41ffc1');jump('eb','predicate');
    mark('yes');emit('b801000000');jump('eb','pack');
    mark('no');emit('33c0');
    mark('pack');emit('49c1e320490bc3c3');
    mark('zero');emit('b8000002004103c348c1e020c3');
  }else{
    emit('41ffc3413bcb');jump('72','limit');
    emit('4533c94533d2');
    mark('fold');emit('453b08');jump('73','ok');
    emit('43837cc80800');jump('74','inactive');
    emit('4183c309413bcb');jump('72','limit');
    emit('438b44c80c4103c1');jump('70','overflow');
    emit('4403d0');jump('70','overflow');jump('eb','next');
    mark('inactive');emit('4183c304413bcb');jump('72','limit');
    mark('next');emit('41ffc1');jump('eb','fold');
    mark('ok');emit('418bc249c1e320490bc3c3');
    mark('overflow');emit('b8000001004103c3');
    mark('fault');emit('48c1e020c3');
  }
  return object();
  function object(){
    for(const [i,label] of fix){
      const delta=labels.get(label)-i-1;
      check(delta>=-128 && delta<=127); b[i]=delta&255;
    }
    check(b.length<=256);
    const out=Buffer.alloc(82+b.length),sym=60+b.length;
    out.writeUInt32LE(0x18664);out.writeUInt32LE(sym,8);out.writeUInt32LE(1,12);
    out.write('.text',20);out.writeUInt32LE(b.length,36);out.writeUInt32LE(60,40);
    out.writeUInt32LE(0x60500020,56);out.set(b,60);out.write('formleaf',sym);
    out.writeUInt32LE(0x200001,sym+12);out[sym+16]=2;out.writeUInt32LE(4,sym+18);
    return out;
  }
}
module.exports={
  compile:(s,w,t)=>encode(s,w,t,false),
  compileMap:(s,w,t)=>encode(s,w,t,false,true),
  compileAll:(s,w,t)=>encode(s,w,t,true)
};
