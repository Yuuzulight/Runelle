'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {createHash}=require('node:crypto');
const {spawnSync,execFileSync}=require('node:child_process');
const {decode,decodeSequence}=require('./hosted');
const stack=require('./stack-check');
const {snapshot,validateSnapshot}=require('./walk-check').helpers;
const {oracle}=require('./sequence-check');
const execute=require('./snapshot-witness');
const digest=b=>createHash('sha256').update(b).digest('hex');
const budgets=[0,1,2,3,4,9,10,11,12,255,256];

// Only these closed fixtures can enter the execution gate. The driver
// produces the expression body. The pinned bootstrap supplies the frame.
const fixtures=[
  ['add',1,2],['add',2147483647,0],['add',2147483647,1],['add',-2147483648,2147483647],
  ['sub',3,-2],['sub',1,9],['sub',-2147483648,1],['sub',2147483647,-1],
  ['mul',46340,46340],['mul',46341,46341],['mul',-2147483648,1],['mul',-2147483648,-1],
];

const nestedFixtures=[
  ['sub',['add',1,2],9],['sub',9,['add',1,2]],
  ['add',['mul',-4,5],['sub',6,7]],
  ['mul',['mul',1,2],['mul',3,4]],
  ['add',['mul',1,2],['mul',3,4]],
  ['sub',['sub',8,2],['add',-2,3]],
  ['mul',['add',2147483647,1],0],
  ['sub',0,['mul',-2147483648,-1]],
  ['add',['sub',-2147483648,1],['mul',46341,46341]],
  ['add',['sub',1,1],['mul',46341,46341]],
  ['mul',['mul',46340,1],['add',46340,1]],
  ['sub',['add',2147483647,0],['sub',0,1]],
];
const typedFixtures=[
  ['eq',-2147483648,-2147483648],['eq',2147483647,-1],
  ['lt',-2147483648,2147483647],['lt',2147483647,-2147483648],
  ['lt',-1,-1],['eq',['add',-1,1],0],['lt',0,['sub',-1,1]],
  ['lt',['mul',-2,3],['sub',-1,2]],['eq',['mul',1,2],['mul',1,2]],
  ['eq',['mul',-1,2],['mul',1,2]],
  ['lt',['add',2147483647,1],0],['eq',0,['sub',-2147483648,1]],
  ['lt',['mul',46341,46341],['sub',-2147483648,1]],
  ['eq',['add',-1,1],['mul',-2147483648,-1]],
];
function spelling(tree) {
  return typeof tree==='string' ? tree : Number.isInteger(tree) ? String(tree) : tree[0]+'('+spelling(tree[1])+','+spelling(tree[2])+')';
}

const product=['mul',['mul',1,2],['mul',1,2]];
const overflow=['mul',46341,46341];
const firstFault=['add',['sub',-2147483648,1],overflow];
const choiceFixtures=[
  [['lt',-2147483648,2147483647],1,firstFault,-2147483648],
  [['lt',2147483647,-2147483648],firstFault,2,2147483647],
  [['eq',['sub',2,1],['add',0,1]],firstFault,3,1],
  [['eq',0,1],2,['sub',1,overflow],-1],
  [['lt',overflow,['add',2147483647,1]],1,2,0],
  [['eq',1,['add',2147483647,1]],firstFault,1,2],
  [['eq',['mul',1,2],['mul',1,2]],product,product,7],
  [['lt',['mul',1,2],['mul',1,2]],product,['add',product[1],product[2]],-7],
];
const safe=['x',-1,2],high=['x',2147483647,1],low=['y',-2147483648,-1];
const armsFixtures=[
  [['lt',-2147483648,0],safe,high,-2147483648],
  [['eq',1,2],low,safe,2147483647],
  [['eq',1,1],high,safe,1],
  [['lt',2,1],safe,low,2],
  [['lt',overflow,1],high,low,3],
  [['eq',0,['add',2147483647,1]],safe,safe,4],
  [['eq',['mul',1,2],['mul',1,2]],['abcdef',0,0],low,5],
  [['lt',['mul',1,2],['add',1,1]],high,['add',1,-1],-6],
];
// Each tuple supplies two declared names and initializers followed
// by the source names of the left and right operands.
const ordinary=['x',-1,'y',2,'x','y'];
const positive=['x',2147483647,'y',1,'y','x'];
const negative=['x',-2147483648,'y',-1,'x','y'];
const copied=['a',1073741824,'b','a','b','a'];
const dualFixtures=[
  [['lt',-2147483648,0],ordinary,positive,-2147483648],
  [['eq',1,2],negative,ordinary,2147483647],
  [['eq',1,1],positive,ordinary,1],
  [['lt',2,1],ordinary,negative,2],
  [['lt',overflow,1],positive,ordinary,3],
  [['eq',0,['add',2147483647,1]],negative,ordinary,4],
  [['eq',['mul',1,2],['mul',1,2]],['abcdef',0,'uvwxyz',1,'uvwxyz','abcdef'],negative,5],
  [['lt',['mul',1,2],['add',1,1]],positive,['add',1,'z',-1,'add','z'],-6],
  [['eq',0,0],copied,ordinary,7],
  [['lt',1,2],['x',-7,'y','x','y','y'],copied,8],
  [['lt',2,1],ordinary,['x',2,'y',2147483647,'x','x'],9],
  [['eq',1,1],['x',0,'y',2147483647,'y','y'],ordinary,10],
];
// Tuple fields are predicate, ordered sums per arm, returned name and declarations.
const outerFixtures=[
  [['lt',-1,0],['xx'],['xx','xx'],'x',[['x',-7]]],
  [['eq',1,0],['xy'],['yx','xx'],'y',[['x',9],['y','x']]],
  [['eq',2,2],['xy','yy'],['xx'],'x',[['x',2147483647],['y',-1]]],
  [['lt',1,0],['xx'],['yx'],'x',[['x',-2147483648],['y',1]]],
  [['eq',['mul',1,2],['mul',1,2]],['xy','yx'],['xx','yy'],'y',[['x',2],['y',3]]],
  [['eq',['add',1,2],['mul',1,2]],['xy','yx'],['xx','yy'],'x',[['x',2],['y',3]]],
  [['lt',0,1],['xx','xy'],['yy'],'y',[['x',2147483647],['y',1]]],
  [['eq',0,1],['yy'],['yy','xx'],'x',[['x',-2147483648],['y',1]]],
  [['eq',1,1],['xy'],['xx'],'y',[['x',1073741824],['y','x']]],
  [['lt',1,0],['xx'],['xx'],'x',[['x',-2147483648]]],
  [['eq',['sub',-2147483648,1],0],['xx'],['xx'],'x',[['x',2147483647]]],
  [['lt',0,['mul',2147483647,2]],['xy'],['xx'],'y',[['x',2147483647],['y',1]]],
];
// String leaves in these fixed trees are lexical references. The
// assembler derives each displacement from the declaration order.
const lookupFixtures=[
  [['eq','x','x'],['xx'],['xx'],'x',[['x',-2]]],
  [['lt','y','x'],['xx'],['xy'],'x',[['x',2147483647],['y',2147483646]]],
  [['lt','x','y'],['yx'],['xx'],'x',[['x',-2147483648],['y',1]]],
  [['eq','x',0],['xx'],['yx'],'y',[['x',1073741824],['y',-1]]],
  [['lt',0,'y'],['xx'],['xy'],'y',[['x',-8],['y','x']]],
  [['eq',['add','x','y'],['mul','y','x']],['xx','yy'],['yx'],'y',[['x',-3],['y',5]]],
  [['lt',['sub','x',-1],['add',2,'y']],['xy'],['yy','xx'],'x',[['x',12],['y',11]]],
  [['eq',['mul','x',2],['mul',1,2]],['xy','yx'],['xx','yy'],'x',[['x',1],['y',2]]],
  [['eq','eq','eq'],[['eq','eq']],[['eq','eq']],'eq',[['eq',12]]],
  [['lt','add',1],[['add','add']],[['add','add']],'add',[['add',7]]],
  [['eq',['add','x','y'],['sub','y','x']],['xy'],['yy'],'y',[['x',2147483647],['y',1]]],
  [['lt',['sub','x',1],['mul','x',-1]],['xx'],['xx'],'x',[['x',-2147483648]]],
  [['lt','x',['mul','y',2]],['xy'],['yy'],'x',[['x',-1],['y',1073741824]]],
  [['eq',['mul','x','x'],['add',1,'y']],['xy'],['xx'],'x',[['x',1],['y',2147483647]]],
  [['eq','x','y'],['xy'],['xx'],'x',[['x',-2147483648],['y',1]]],
  [['lt','x','y'],['xx','yy'],['xx'],'y',[['x',0],['y',2147483647]]],
];
// The first initializer executes before the frame exists. In the
// second, only slot one is live. Branches run with the full frame.
const initFixtures=[
  [['lt','x',0],['xx'],['xx'],'x',[['x',['add',['mul',-1,-2],['sub',5,1]]]]],
  [['eq','x','y'],['xy'],['yy'],'y',[['x',['sub',1,3]],['y',['add',-1,-1]]]],
  [['lt','x','y'],['yx'],['xx'],'y',[['x',['add',2,3]],['y',['mul','x',['sub',4,2]]]]],
  [['eq','y',['add','x',1]],['xy'],['xx'],'x',[['x',7],['y',['sub','x',3]]]],
  [['lt','x','y'],['xy'],['xx'],'x',[['x',-2147483647],['y',['sub','x',-2147483647]]]],
  [['lt','x','y'],['xy'],['xx'],'y',[['x',2147483647],['y',['sub','x','x']]]],
  [['eq','x','y'],['xx'],['xy'],'y',[['x',-2147483648],['y',['add','x',2147483647]]]],
  [['lt','y','x'],['xy'],['yx'],'y',[['x',6],['y',['add',['mul','x','x'],['sub',1,'x']]]]],
  [['eq',['mul',1,2],['mul',1,2]],['xy'],['yy'],'y',[['x',['mul',1,2]],['y',['mul',2,3]]]],
  [['lt',['mul',1,2],['mul',1,2]],['xy'],['xx'],'x',[['x',['add',1,2]],['y',['mul',2,3]]]],
  [['lt','x',1],['xx'],['xx'],'x',[['x',['add',2147483647,1]]]],
  [['lt','x',1],['xx'],['xx'],'x',[['x',['add',1,['mul',-2147483648,-1]]]]],
  [['eq','x','y'],['xx'],['yy'],'x',[['x',['sub',-2147483648,1]],['y',['mul',2147483647,2]]]],
  [['eq','x','y'],['xx'],['yy'],'x',[['x',2147483647],['y',['add','x',1]]]],
  [['lt','y','x'],['xx'],['yy'],'y',[['x',-2147483648],['y',['sub',0,['mul','x',-1]]]]],
  [['eq','x','y'],['xy'],['xx'],'y',[['x',2147483647],['y',['add',['mul','x',2],['add','x',1]]]]],
  [['lt',['add','x','y'],0],['xx'],['yy'],'x',[['x',['sub',2147483647,0]],['y',['sub',2,1]]]],
  [['lt','x','y'],['yy'],['xx'],'x',[['x',1],['y',['mul','x',1073741824]]]],
];
const returnFixtures=[
  [['lt','x','y'],['xy'],['xx'],['add',['mul','x','y'],['sub','y','x']],[['x',4],['y',['mul','x',2]]]],
  [['eq','x','y'],['yy'],['xy'],['sub',['add','y','x'],['mul','x','y']],[['x',3],['y',['add','x',2]]]],
  [['lt','y','x'],['yx'],['xx'],['sub','x','y'],[['x',2147483647],['y',0]]],
  [['eq','x',0],['xx'],['xx'],['sub',-2147483647,'x'],[['x',1]]],
  [['eq','x',2],['xx'],['xx'],['mul','x',-3],[['x',2]]],
  [['eq','x','y'],['xy'],['xx'],'y',[['x',3],['y','x']]],
  [['lt','x',1],['xx'],['xx'],-2147483648,[['x',0]]],
  [['lt',1,2],['xy'],['yy'],['add',['mul',2,3],['add',5,6]],[['x',['mul',2,3]],['y',4]]],
  [['lt',2,1],['xy'],['yy'],['add',['mul',2,3],['add',5,6]],[['x',['add',2,3]],['y',4]]],
  [['lt','x',2],['xx'],['xx'],['add','x',2147483647],[['x',1]]],
  [['eq','x',1],['xx'],['xx'],['sub',-2147483648,'x'],[['x',2]]],
  [['lt','x','y'],['xy'],['xx'],['mul','y',2],[['x',1],['y',1073741824]]],
  [['eq','x',1],['xx'],['xx'],['add',['mul','x',2147483647],['add','x',2147483647]],[['x',2]]],
  [['lt','x','y'],['yy'],['xy'],['add','x',['mul','y',2147483647]],[['x',1],['y',['add','x',1]]]],
  [['lt','x','y'],['yy'],['xx'],['mul','y',2],[['x',1],['y',1073741824]]],
  [['eq','x','y'],['xx'],['yy'],['sub',-2147483648,'x'],[['x',1],['y',1073741824]]],
  [['eq',['add','x',1],0],['xx'],['xx'],['mul','x',2],[['x',2147483647]]],
  [['lt','x','y'],['xy'],['xx'],['add','x',1],[['x',2147483647],['y',['mul','x',2]]]],
];
function ordinaryInt(compile,text) {
  // main has a special truth() rule. Use an ordinary declared Int
  // return for the independent type check. This wrapper stays data.
  return compile(Buffer.from('system art calc()->Int { '+text+' } art main()->Int { return calc() }'));
}
function outerStatement([test,left,right,last,bindings]) {
  const arm=list=>list.map(([a,b])=>'add('+a+','+b+')').join(' ');
  return bindings.map(([name,x])=>'bind '+name+'='+spelling(x)).join(' ')+
    ' if '+spelling(test)+'{'+arm(left)+'}else{'+arm(right)+'}return '+spelling(last);
}

function dualStatement([test,left,right,last]) {
  const arm=([a,x,b,y,l,r])=>'bind '+a+'='+x+' bind '+b+'='+y+' add('+l+','+r+')';
  return 'if '+spelling(test)+' { '+arm(left)+' } else { '+arm(right)+' } return '+last;
}

function boundStatement([test,left,right,last]) {
  const arm=([name,x,y])=>'bind '+name+'='+x+' add('+name+','+y+')';
  return 'if '+spelling(test)+' { '+arm(left)+' } else { '+arm(right)+' } return '+last;
}

function statement([test,left,right,last]) {
  return 'if '+spelling(test)+' { '+spelling(left)+' } else { '+spelling(right)+' } return '+last;
}

function evaluate(row,body,compile) {
  const typed=typedFixtures.includes(row);
  const returns=returnFixtures.includes(row);
  const outer=returns || initFixtures.includes(row) || lookupFixtures.includes(row) || outerFixtures.includes(row),dual=outer || dualFixtures.includes(row),arms=dual || armsFixtures.includes(row);
  const choice=arms || choiceFixtures.includes(row);
  assert(choice || typed || fixtures.includes(row) || nestedFixtures.includes(row));
  const {status,bytes}=compile(Buffer.from(typed ? 'system return '+spelling(row) :
    'system art main()->Int { '+(outer ? outerStatement(row) : dual ? dualStatement(row) : arms ? boundStatement(row) : choice ? statement(row) : 'return '+spelling(row))+' }'));
  assert.equal(status,0);
  const full=Buffer.concat([Buffer.from('41be00020000e900000000','hex'),body,Buffer.from([195])]);
  assert.deepEqual(full,bytes);
  if (returns) {
    const ordinary=ordinaryInt(compile,outerStatement(row));
    assert.equal(ordinary.status,0);
    const end=11+ordinary.bytes.readInt32LE(7);
    assert.equal(end,full.length);
    assert.deepEqual(ordinary.bytes.subarray(11,end),full.subarray(11));
  }
  // Lay out both subtrees, recording only the first signed failure.
  // A right operand inherits the outstanding push of its parent.
  const assembly=[],targets=[];
  let pc=11,depth=0,site=0;
  function visit(tree,held,level,active=true) {
    if (outer && typeof tree==='string') {
      assert(locals.has(tree));
      tree=locals.get(tree);
    }
    if (arms && tree.slot) {
      assert(tree.slot===1 || dual && tree.slot===2);
      offsets.push([pc+2,-8*tree.slot]);
      assembly.push('mov eax,DWORD PTR [rbp-'+8*tree.slot+']');
      pc+=3;
      return BigInt(tree.value);
    }
    if (Number.isInteger(tree)) {
      assembly.push('mov eax,'+tree);
      pc+=5;
      return BigInt(tree);
    }
    assert(level<2);
    const [op,a,b]=tree;
    const x=visit(a,held,level+1,active);
    assembly.push('push rax');
    pc++;
    const y=visit(b,held+1,level+1,active);
    if (op==='lt' || op==='eq') {
      assert((typed || choice) && level===0);
      assembly.push('mov edx,eax','pop rax','cmp eax,edx',op==='lt'?'setl al':'sete al','movzx eax,al');
      pc+=11;
      return BigInt(op==='lt' ? x<y : x===y);
    }
    assembly.push('mov edx,eax','pop rax',(op==='mul'?'imul':op)+' eax,edx',
      'jno 2f','mov ecx,3','call [r15+32]','2:');
    pc+=op==='mul'?17:16;
    targets.push(0x401100+pc);
    const z=op==='mul' ? x*y : op==='sub' ? x-y : x+y;
    if (active && !site && z!==BigInt.asIntN(32,z)) {
      site=pc;
      depth=16+8*held;
    }
    return z;
  }
  const offsets=[];
  let beforeFrame=false;
  const locals=new Map();
  if (outer) for (const [name,init] of row[4]) {
    assert(!locals.has(name) && locals.size<2);
    const v=visit(init,locals.size?2:0,0);
    if (!locals.size && site) beforeFrame=true;
    if (!locals.size) { assembly.push('push rbp','mov rbp,rsp'); pc+=4; }
    assembly.push('push rax');
    pc++;
    locals.set(name,{slot:locals.size+1,value:v});
  }
  const held=outer?1+locals.size:0;
  function arm(tree,active) {
    if (outer) {
      for (const [a,b] of tree) visit(['add',locals.get(a),locals.get(b)],held,0,active);
      return;
    }
    if (!arms) return visit(tree,0,0,active);
    const [,x,y]=tree;
    visit(x,0,0,active);
    assembly.push('push rbp','mov rbp,rsp','push rax');
    pc+=5;
    if (dual) {
      const [first,,second,init,l,r]=tree;
      const locals=new Map([[first,{slot:1,value:x}]]);
      assert(first!==second);
      const v=visit(Number.isInteger(init)?init:locals.get(init),2,0,active);
      assembly.push('push rax');
      pc++;
      locals.set(second,{slot:2,value:v});
      visit(['add',locals.get(l),locals.get(r)],3,0,active);
      assembly.push('pop rcx','pop rcx','pop rbp');
      pc+=3;
      return;
    }
    visit(['add',{slot:1,value:x},y],2,0,active);
    assembly.push('pop rcx','pop rbp');
    pc+=2;
  }
  let value,otherwise,resume;
  if (choice) {
    const taken=Boolean(visit(row[0],held,0));
    assembly.push('test eax,eax','{disp32} je .Lelse');
    pc+=8;
    const conditional=pc-4;
    arm(row[1],taken);
    assembly.push('{disp32} jmp .Lend','.Lelse:');
    pc+=5;
    otherwise=pc;
    arm(row[2],!taken);
    assembly.push('.Lend:');
    resume=pc;
    value=visit(row[3],held,0);
    if (outer) {
      for (let i=0;i<locals.size;i++) assembly.push('pop rcx');
      assembly.push('pop rbp');
      pc+=held;
    }
    assert(full.length<=(outer ? 207 : dual ? 182 : arms ? 172 : 246) && site<=255);
    for (const [field,target] of [[conditional,otherwise],[otherwise-4,resume]]) {
      const validate=buf=>{
        assert(field>=11 && field+4<target && target+5<buf.length);
        assert.equal(field+4+buf.readInt32LE(field),target);
      };
      validate(full);
      for (const dest of [field,field+4,target+1,full.length,2147483647]) {
        const damaged=Buffer.from(full);
        damaged.writeInt32LE(dest-field-4,field);
        assert.throws(()=>validate(damaged),assert.AssertionError);
      }
    }
  } else value=visit(row,0,0);
  assert.equal(full.length,pc+1);
  const trap=site!==0;
  const output=Buffer.alloc(trap ? 0 : 4);
  if (!trap) output.writeInt32LE(Number(value));
  const cwd=fs.mkdtempSync('/tmp/runelle-arithmetic-');
  const env={PATH:'/usr/bin:/bin',LC_ALL:'C'};
  const run=(cmd,...args)=>execFileSync(cmd,args,{cwd,env,timeout:2000,maxBuffer:32768}).toString();
  const read=file=>fs.readFileSync(join(cwd,file));
  const write=(file,data)=>fs.writeFileSync(join(cwd,file),data,{flag:'wx'});
  try {
    write('ref.S',['.intel_syntax noprefix','.text','mov r14d,512','{disp32} jmp 1f','1:',
      ...assembly,'ret',''].join('\n'));
    run('as','--64','-o','ref.o','ref.S');
    run('objcopy','-O','binary','-j','.text','ref.o','ref.bin');
    const assembled=read('ref.bin');
    assert.deepEqual(assembled,full);
    if (returns) {
      const cleanup=full.length-1-held;
      assert(resume<cleanup);
      assert.deepEqual(full.subarray(cleanup),Buffer.from([...Array(locals.size).fill(89),93,195]));
      for (let i=cleanup;i<full.length;i++) {
        const damaged=Buffer.from(full);
        damaged[i]^=1;
        assert.throws(()=>assert.deepEqual(damaged,assembled),assert.AssertionError);
      }
    }
    for (const [offset,disp] of offsets) {
      assert.equal(full.readInt8(offset),disp);
      for (const invalid of [disp===-8?-16:-8,-1,0,8]) {
        const damaged=Buffer.from(full);
        damaged.writeInt8(invalid,offset);
        assert.throws(()=>assert.deepEqual(damaged,assembled),assert.AssertionError);
      }
    }
    const runtime=fs.readFileSync(join(__dirname,'top-runtime.S'));
    assert.equal(digest(runtime),'d99ec83ef3da7c5db6c21158f44961e6d39aa2b7caead60ead9e8332eef7b75b');
    // A selected add traps after popping its operand, with the saved
    // RBP and the live locals still below the entry return address.
    const live=outer ? trap && !beforeFrame : arms && depth===(dual?40:32);
    write('runtime.S',runtime.toString().replace('cmp r14d,511','cmp r14d,512')
      .replace('lea rax,[r12-32]',live ? 'lea rax,[r12-16]' : 'xor eax,eax'));
    write('verified.bin',full);
    run('as','--64','--defsym','depth='+depth,'--defsym','site='+site,'-o','w.o','runtime.S');
    run('objcopy','-O','binary','-j','.text','w.o','text');
    const text=read('text');
    assert.equal(digest(text.subarray(0,254)),live ?
      '1401e76cc4f3f309e59cb1bbf840e10ade17d8ea9011167d01d5e352c68b2da9' : 'f4ee7874d5e2559cd4dcfa8a9150d4ce8d3696acb3538ae2315b140cd586e5c1');
    assert.deepEqual(text.subarray(254),Buffer.concat([Buffer.from([depth,site]),full]));
    run('ld','-nostdlib','-z','noexecstack','-Ttext=0x401000','-o','witness','w.o');
    for (const f of ['ref.o','w.o','witness']) assert.match(run('readelf','-r',f),/no relocations/);
    const ph=run('readelf','-lW','witness');
    assert.match(ph,/Entry point 0x401000/);
    assert.match(ph,/There are 3 program headers/);
    assert.match(ph,/GNU_STACK.* RW /);
    const size='0x'+text.length.toString(16).padStart(6,'0');
    assert.deepEqual(ph.split('\n').filter(l=>/^  LOAD /.test(l)).map(l=>l.trim().split(/\s+/)),[
      ['LOAD','0x000000','0x0000000000400000','0x0000000000400000','0x0000e8','0x0000e8','R','0x1000'],
      ['LOAD','0x001000','0x0000000000401000','0x0000000000401000',size,size,'R','E','0x1000'],
    ]);
    assert.deepEqual(read('witness').subarray(4096,4096+text.length),text);
    const listing=run('objdump','-d','--start-address=0x401100','-Mintel','--no-show-raw-insn','witness');
    if (arms) {
      assert.deepEqual([...listing.matchAll(/mov\s+eax,DWORD PTR \[rbp-0x([0-9a-f]+)\]/g)]
        .map(m=>-parseInt(m[1],16)),offsets.map(([,disp])=>disp));
      assert.equal([...listing.matchAll(/pop\s+rcx/g)].length,outer?locals.size:dual?4:2);
      assert.equal([...listing.matchAll(/pop\s+rbp/g)].length,outer?1:2);
    }
    if (choice) {
      assert.deepEqual([...listing.matchAll(/(je|jmp)\s+([a-f0-9]+) /g)].map(m=>[m[1],parseInt(m[2],16)]),
        [['jmp',0x40110b],['je',0x401100+otherwise],['jmp',0x401100+resume]]);
    }
    if (typed || choice) {
      assert.match(listing,(choice ? row[0][0] : row[0])==='lt' ? /setl\s+al/ : /sete\s+al/);
      assert.match(listing,/movzx\s+eax,al/);
    }
    assert.match(listing,/jmp\s+40110b /);
    assert.deepEqual([...listing.matchAll(/jno\s+([a-f0-9]+) /g)].map(m=>parseInt(m[1],16)),targets);
    assert.equal([...listing.matchAll(/call\s+QWORD PTR \[r15\+0x20\]/g)].length,targets.length);
    const result=spawnSync('./witness',[],{cwd,env,input:Buffer.alloc(0),timeout:2000,maxBuffer:16});
    if (result.error) throw result.error;
    assert.deepEqual([result.status,result.stdout,result.stderr.length],[trap ? 3 : 0,output,0]);
    return trap;
  } finally { fs.rmSync(cwd,{recursive:true,force:true}); }
}

function witness(image,expected,n,compile) {
  let executions=0,traps=0;
  const hosted=decodeSequence(expected),short=decodeSequence(expected,true);
  const counts={0:0,2:0,3:0,6:0};
  function check(data,error,profile='arith') {
    const result=oracle(data,error,n,profile);
    try {
      assert.deepEqual((profile==='arith' ? hosted : short)(data,error),result);
      const body=execute(image,expected,snapshot(data,error),[result.status,result.bytes],validateSnapshot,profile);
      if (body && n===256 && !error) {
        const row=fixtures.find(([op,a,b])=>data.equals(Buffer.from(op+'('+a+','+b+')')));
        if (row) {
          if (evaluate(row,body,compile)) traps++;
          executions++;
        }
      }
    } catch(e) { throw Error(JSON.stringify([n,data.toString('hex'),error]),{cause:e}); }
    if (profile==='arith') counts[result.status]++;
    else assert.deepEqual(result,{status:2,bytes:Buffer.alloc(0)});
  }
  const cases=['add(1,2)','sub(3,-2)','mul(-2,-3)','mul(0,0) ','add(1,2147483648)','sub(-2147483649,0)'];
  if (n===256) cases.push('','1','add','add(','add()','add(1)','add(1,2','add(,2)','add(1,)',
    'sub(1,,2)','mul(1 2)','add(1,2,3)','sub(1,2)!','add(1,2)a','mul(1,2)\0','sub(1,2a)',
    'div(1,0)','eq(1,2)','band(1,2)','put(4,5)','shr(1,2)','Add(1,2)','read()','add(add(1,2),3)',
    'add(1,mul(1,2))','add(a,1)','sub(1,+2)','mul(--1,2)','add(1,-2147483649)','mul(2147483648,0)',
    'add(2147483647,1)','sub(-2147483648,1)','mul(-2147483648,-1)','mul(46340,46340)',
    'mul(46341,46341)','sub(2147483647,-1)','add(-2147483648,2147483647)','sub(1,9)',
    'add(2147483647,0)','mul(-2147483648,1)',' sub ( - 001,\t-2 )\n','add(1,2)abcdefg');
  if (n>=255) cases.push('add(1,2)'.padEnd(256),'mul(1,2)'.padStart(256));
  for (const text of cases) for (const fail of [false,true]) check(Buffer.from(text),fail);
  if (n===256) for (const text of ['add(1,2)','mul(1,2)','sub(1,2) ']) check(Buffer.from(text),false,'arith-short');
  if (n===256) assert.deepEqual([executions,traps],[12,5]);
  assert.deepEqual([counts[0],counts[2],counts[3],counts[6]],[
    [0,0,0,12],[0,0,0,12],[0,0,0,12],[0,0,0,12],[0,0,0,12],
    [4,0,4,4],[4,0,4,4],[4,0,4,4],[4,0,4,4],[6,4,6,0],[17,56,27,0],
  ][budgets.indexOf(n)]);
  console.log('Native checked arithmetic',n,counts);
}

function nestedWitness(image,expected,n,compile) {
  const hosted=decodeSequence(expected),short=decodeSequence(expected,true);
  let runs=0,traps=0;
  const counts={0:0,2:0,3:0,6:0};
  function check(text,error,small=false) {
    const data=Buffer.from(text),profile=small?'nested-short':'nested';
    const result=oracle(data,error,n,profile);
    try {
      assert.deepEqual((small?short:hosted)(data,error),result);
      const body=execute(image,expected,snapshot(data,error),[result.status,result.bytes],validateSnapshot,profile);
      if (small) return result;
      counts[result.status]++;
      if (body && n===256 && !error) {
        const row=nestedFixtures.find(f=>spelling(f)===text);
        if (row) {
          if (evaluate(row,body,compile)) traps++;
          runs++;
        }
      }
    } catch (e) { throw Error(JSON.stringify([n,text,error,small]),{cause:e}); }
    return result;
  }
  const cases=['add(1,mul(2,3))','sub(add(1,2),3) ','mul(2,sub(1,2))!',
    'add(1,add(2,add(3,4)))','add(mul(1,2),3)  '];
  if (n===256) cases.push(...nestedFixtures.map(spelling),'','0','-2147483648','mul(1,2)',
    'add(mul(sub(1,2),3),4)','mul(add(1,sub(2,3)),4)','add(1,mul(sub(1,2),3))',
    'add(mul(1,2),sub(3,4))a','add(1,sub(3,))','sub(add(1,2),3','add(1,sub(2,3,4))',
    'add(1,sub(2,3)','sub(add(1,2)3)','mul(1,foo(2,3))','sub(band(1,2),3)',
    'sub(1,eq(1,2))','add(1,get(7))','add(-2147483649,sub(1,2))','mul(1,sub(2,2147483648))',
    'mul(1,  sub(- 2,3))','add(1,sub(3,4))'.padEnd(256));
  for (const text of cases) for (const error of [false,true]) check(text,error);
  if (n===256) {
    assert.deepEqual(check(spelling(nestedFixtures[3]),false,true),{status:2,bytes:Buffer.alloc(0)});
    assert.equal(check(spelling(nestedFixtures[4]),false,true).bytes.length,73);
    assert.deepEqual(check(spelling(nestedFixtures[3])+' ',true,true),{status:2,bytes:Buffer.alloc(0)});
    assert.deepEqual(check(spelling(nestedFixtures[3]),true,true),{status:3,bytes:Buffer.alloc(0)});
    assert.deepEqual([runs,traps],[12,5]);
    console.log('Nested evaluations',runs,traps);
  }
  assert.deepEqual([counts[0],counts[2],counts[3],counts[6]],[
    [0,0,0,10],[0,0,0,10],[0,0,0,10],[0,0,0,10],[0,0,0,10],
    [1,1,2,6],[2,1,3,4],[3,3,4,0],[3,3,4,0],[3,3,4,0],[20,31,25,0],
  ][budgets.indexOf(n)]);
  console.log('Native nested arithmetic',n,counts);
}

const mismatches=['add(0,lt(1,2))','mul(eq(0,0),0)','sub(lt(1,0),1)','eq(lt(1,0),1)','eq(1,lt(0,1))',
  'lt(eq(0,0),lt(1,0))','add(eq(1,2),mul(46341,46341))'];

function typedWitness(image,expected,n,compile) {
  const hosted=decodeSequence(expected),short=decodeSequence(expected,true);
  const counts={0:0,2:0,3:0,6:0};
  let runs=0,traps=0;
  function check(text,error,small=false) {
    const data=Buffer.from(text),profile=small?'typed-short':'typed';
    const result=oracle(data,error,n,profile);
    try {
      assert.deepEqual((small?short:hosted)(data,error),result);
      const body=execute(image,expected,snapshot(data,error),[result.status,result.bytes],validateSnapshot,profile);
      if (small) return result;
      counts[result.status]++;
      if (n===256 && !error) {
        if (mismatches.includes(text)) {
          assert.deepEqual(result,{status:2,bytes:Buffer.alloc(0)});
          assert.deepEqual(compile(Buffer.from('system return '+text)),result);
        }
        const row=typedFixtures.find(f=>spelling(f)===text);
        if (row) {
          assert(body);
          if (evaluate(row,body,compile)) traps++;
          runs++;
        }
      }
    } catch (e) { throw Error(JSON.stringify([n,text,error,small]),{cause:e}); }
    return result;
  }
  const cases=['eq(1,1)','lt(-1,0)','lt(add(1,2),3)','eq(1,mul(1,2)) ',
    'add(eq(1,2),3)','lt(1,eq(2,2))','eq(eq(1,2),lt(2,3))'];
  if (n===256) cases.push(...typedFixtures.map(spelling),'','1','-1073741824','eq(0,1)!','lt(0,1)a',
    'eq(0,1','eq(,1)','lt(1,)','eq(1,2,3)','lt(1,+2)','eq(1,2147483648)','lt(-2147483649,0)',
    'lt(add(mul(1,2),3),4)','eq(0,mul(1,sub(2,3)))','eq(1,get(7))','eq(1,true)',
    ...mismatches,'eq(0,0)'.padStart(256),
    'eq(1,2)abcdefg','mul(mul(1,2),mul(3,4))');
  for (const text of cases) for (const error of [false,true]) check(text,error);
  if (n===256) {
    const max='eq(mul(1,2),mul(1,2))';
    assert.equal(check('lt(add(1,2),mul(1,2))',false,true).bytes.length,67);
    assert.deepEqual(check(max,false,true),{status:2,bytes:Buffer.alloc(0)});
    assert.deepEqual(check(max,true,true),{status:3,bytes:Buffer.alloc(0)});
    assert.deepEqual(check(max+' ',true,true),{status:2,bytes:Buffer.alloc(0)});
    assert.deepEqual([runs,traps],[14,4]);
    console.log('Typed evaluations',runs,traps);
  }
  assert.deepEqual([counts[0],counts[2],counts[3],counts[6]],[
    [0,0,0,14],[0,0,0,14],[0,0,0,14],[0,0,0,14],[2,0,2,10],[4,2,6,2],
    [4,3,7,0],[4,3,7,0],[4,3,7,0],[4,3,7,0],[22,34,38,0],
  ][budgets.indexOf(n)]);
  console.log('Native typed comparison',n,counts);
}

function choiceWitness(image,expected,n,compile,family) {
  const returns=family==='result',init=returns || family==='init',lookup=init || family==='lookup',outer=lookup || family==='outer';
  const dual=outer || family==='dual',arms=dual || family==='arms';
  const hosted=decodeSequence(expected),short=decodeSequence(expected,true);
  const counts={0:0,2:0,3:0,6:0};
  let runs=0,traps=0;
  function check(text,error,small=false) {
    const data=Buffer.from(text),profile=small?family+'-short':family;
    const result=oracle(data,error,n,profile);
    try {
      assert.deepEqual((small?short:hosted)(data,error),result);
      const body=execute(image,expected,snapshot(data,error),[result.status,result.bytes],validateSnapshot,profile);
      if (small) return result;
      counts[result.status]++;
      if (n===256 && !error) {
        const row=outer ? (returns?returnFixtures:init?initFixtures:lookup?lookupFixtures:outerFixtures).find(f=>outerStatement(f)===text) : dual ? dualFixtures.find(f=>dualStatement(f)===text) : arms ? armsFixtures.find(f=>boundStatement(f)===text) : choiceFixtures.find(f=>statement(f)===text);
        if (row) {
          assert(body);
          if (evaluate(row,body,compile)) traps++;
          runs++;
        }
      }
    } catch (e) { throw Error(JSON.stringify([n,text,error,small]),{cause:e}); }
    return result;
  }
  if (returns) {
    const base='bind x=1 if eq(x,x){add(x,x)}else{add(x,x)}return add(x,2)';
    const pair='bind x=1 bind y=mul(x,2) if lt(x,y){add(x,y)}else{add(y,x)}return sub(y,x)';
    const nested=pair.replace('sub(y,x)','add(mul(x,y),sub(y,x))');
    const left=base.replace('x,2','z,2'),right=base.replace('x,2','x,z');
    const bool=pair.replace('sub','eq'),sticky=base.replace('add(x,2)','add(eq(x,1),x)');
    // Input faults can precede lookup, scalar checks or leave ticks.
    const thresholds=[[base,51,52,0],[pair,69,73,0],[nested,82,84,0],
      [left,Infinity,50,2],[right,51,52,2],[bool,68,70,2],[sticky,54,56,2]];
    for (const [text,read,done,last] of thresholds) for (const error of [false,true])
      assert.equal(check(text,error).status,error && n>=read?3:n<done?6:last);
    if (n===256) {
      const invalid=[left,right,bool,pair.replace('sub','lt'),pair.replace('y=mul','x=mul'),
        pair.replace('sub(y,x)','mul(y,add(z,x))'),pair.replace('sub(y,x)','mul(y,)'),
        pair.slice(0,-1),pair.replace('sub(y,x)','sub(x,x,y)'),base.replace('add(x,2)',''),
        base.replace('add(x,2)','2147483648'),base.replace('add(x,2)','-2147483649'),
        base.replace('add(x,2)','x2'),base.replace('add(x,2)','add(x,2) x')];
      for (const text of invalid)
        assert.deepEqual(ordinaryInt(compile,text),{status:2,bytes:Buffer.alloc(0)},text);
      const max=outerStatement(returnFixtures[7]);
      const over=max.replace('add(5,6)','mul(5,6)');
      const restricted=[sticky,over,base.replace('add(x,2)','add(x,add(x,add(x,2)))'),
        pair.replace('sub(y,x)','band(x,y)'),pair.replace(' if',' bind z=1 if')];
      for (const text of restricted) assert.equal(ordinaryInt(compile,text).status,0,text);
      const refused=[...invalid.slice(3),...restricted.slice(1)];
      for (const text of refused) for (const error of [false,true]) {
        const r=check(text,error);
        assert(r.status===2 || error && r.status===3);
        assert.equal(r.bytes.length,0);
      }
      for (const row of returnFixtures) {
        const text=outerStatement(row);
        const result=check(text,false);
        assert.equal(result.status,0);
        assert.deepEqual(check(text,true),{status:3,bytes:Buffer.alloc(0)});
        if (text===max) assert.equal(result.bytes.length,195);
      }
      assert.equal(check(outerStatement(returnFixtures[8]),false,true).bytes.length,194);
      for (const error of [false,true])
        assert.deepEqual(check(max,error,true),{status:error?3:2,bytes:Buffer.alloc(0)});
      assert.deepEqual([runs,traps],[18,9]);
    }
    console.log('Native return expressions',n,counts,runs,traps);
    return;
  }
  if (init) {
    const base='bind x=add(1,2) if eq(x,x){add(x,x)}else{add(x,x)}return x';
    const pair='bind x=1 bind y=mul(x,2) if lt(x,y){add(x,y)}else{add(y,x)}return y';
    const self=base.replace('1,2','x,2'),duplicate=pair.replace('y=','x=');
    const missing=pair.replace('x,2','x,z'),bool=pair.replace('mul','eq');
    const sticky=pair.replace('mul(x,2)','add(eq(x,1),x)');
    const cases=[base,pair,self,duplicate,missing,bool,sticky];
    if (n===256) {
      const invalid=[self,duplicate,missing,bool,pair.replace('x=1','x=add(y,1)'),
        pair.replace('x,2','y,1'),pair.replace('x,2','x,'),pair.replace('x,2','x 2'),
        pair.replace('x,2)','x,2'),pair.replace('x,2','x,2,3'),base.replace('1,2','mul(1,-z),1'),
        base.replace('1,2','2147483648,1'),base.replace('1,2','-2147483649,1'),
        outerStatement(initFixtures[10]).replace('return x','return z')];
      for (const text of invalid)
        assert.deepEqual(compile(Buffer.from('system art main()->Int { '+text+' }')),{status:2,bytes:Buffer.alloc(0)},text);
      const over=outerStatement(initFixtures[8]).replace('mul(1,2)','mul(mul(1,2),2)');
      // 120 bytes of declarations and 68 of predicate leave only
      // three bytes after the four-byte conditional jump prefix.
      const partial=outerStatement(initFixtures[8]).replace('x=mul(1,2) bind y=mul(2,3)',
        'x=add(add(1,2),3) bind y=add(add(x,x),add(1,x))');
      const restricted=[sticky,over,partial,pair.replace('mul(x,2)','add(x,sub(mul(1,2),1))'),
        pair.replace(' if',' bind z=add(x,y) if'),base.replace('add','band')];
      for (const text of restricted)
        assert.equal(compile(Buffer.from('system art main()->Int { '+text+' }')).status,0,text);
      for (const text of [...invalid,...restricted,pair+'!'])
        assert.deepEqual(oracle(Buffer.from(text),false,n,family),{status:2,bytes:Buffer.alloc(0)},text);
      cases.push(...invalid.slice(4),...restricted.slice(1),pair+'!',pair.padStart(256),...initFixtures.map(outerStatement));
    }
    for (const text of cases) for (const error of [false,true]) {
      const {status,bytes}=check(text,error);
      if (text===self || text===duplicate || text===missing || text===bool)
        assert.equal(status,n<(text===self?11:text===duplicate?17:text===missing?24:25)?6:2);
      if (text===base || text===pair || text===sticky) {
        const read=text===base?50:text===pair?64:68;
        assert.equal(status,error && n>=read ? 3 : n<read+(text===base?2:3) ? 6 : text===sticky?2:0);
      }
      if (n===256 && !error && text===outerStatement(initFixtures[8])) assert.equal(bytes.length,195);
    }
    if (n===256) {
      assert.equal(check(outerStatement(initFixtures[9]),false,true).bytes.length,194);
      for (const error of [false,true])
        assert.deepEqual(check(outerStatement(initFixtures[8]),error,true),{status:error?3:2,bytes:Buffer.alloc(0)});
      assert.deepEqual([runs,traps],[18,10]);
    }
    console.log('Native initializers',n,counts,runs,traps);
    return;
  }
  if (lookup) {
    const base='bind x=1 if eq(x,x){add(x,x)}else{add(x,x)}return x';
    const pair='bind x=1 bind y=2 if lt(y,2){add(x,y)}else{add(y,x)}return y';
    const left=base.replace('x,x','z,x'),right=base.replace('x,x','x,z');
    const duplicate=pair.replace('y=2','x=2');
    const cases=[base,pair,left,right,duplicate];
    if (n===256) {
      const invalid=[left,right,duplicate,pair.replace('y=2','y=y'),pair.replace('x=1','x=y'),
        pair.replace('lt(y,2)','lt(add(x,z),y)'),pair.replace('lt(y,2)','lt(y,mul(z,x))'),
        pair.replace('lt(y,2)','lt(y,x'),base.replace('x,x','x,'),base.replace('x,x',',x')];
      for (const text of invalid)
        assert.deepEqual(compile(Buffer.from('system art main()->Int { '+text+' }')),{status:2,bytes:Buffer.alloc(0)});
      // The pinned system dialect accepts these. This profile still
      // requires a Bool root, Int children and at most two operators deep.
      const restricted=['x','add(x,y)','lt(eq(x,y),x)','eq(y,lt(x,y))','lt(add(x,mul(y,x)),y)']
        .map(expr=>pair.replace('lt(y,2)',expr));
      for (const text of restricted)
        assert.equal(compile(Buffer.from('system art main()->Int { '+text+' }')).status,0);
      const refused=[...invalid,...restricted,base+'!',pair.replace('y=2','y=2 bind z=3'),
        pair.replace('lt(y,2)','lt(mul(x,2147483648),y)'),
        pair.replace('lt(y,2)','lt(sub(y,-2147483649),x)'),
        outerStatement(lookupFixtures[10]).replace('return y','return z')];
      for (const text of refused)
        assert.deepEqual(oracle(Buffer.from(text),false,n,family),{status:2,bytes:Buffer.alloc(0)},text);
      cases.push(...refused.slice(3),...lookupFixtures.map(outerStatement),base.padStart(256),
        outerStatement(outerFixtures[4]));
    }
    for (const text of cases) for (const error of [false,true]) {
      const {status,bytes}=check(text,error);
      if (text===left || text===right || text===duplicate)
        assert.equal(status,n<(text===left?16:text===right?18:17)?6:2);
      if (text===base || text===pair)
        assert.equal(status,error && n>=(text===base?46:57)?3:n<(text===base?48:60)?6:0);
      if (n===256 && !error && text===outerStatement(outerFixtures[4])) assert.equal(bytes.length,195);
    }
    if (n===256) {
      assert.equal(check(outerStatement(lookupFixtures[7]),false,true).bytes.length,193);
      assert.equal(check(outerStatement(outerFixtures[5]),false,true).bytes.length,194);
      for (const error of [false,true])
        assert.deepEqual(check(outerStatement(outerFixtures[4]),error,true),{status:error?3:2,bytes:Buffer.alloc(0)});
      assert.deepEqual([runs,traps],[16,7]);
    }
    console.log('Native predicate lookup',n,counts,runs,traps);
    return;
  }
  if (outer) {
    const base='bind x=1 if eq(1,2){add(x,x)}else{add(x,x)}return x';
    const pair=base.replace(' if',' bind y=x if').replace('add(x,x)','add(x,y)').replace('return x','return y');
    const duplicate=pair.replace('y=x','x=x'),missing=base.replace('x,x','x,y'),late=pair.replace('return y','return z');
    const cases=[base,pair,duplicate,missing,late];
    if (n===256) {
      const rejected=[duplicate,missing,late,pair.replace('x=1','x=y'),pair.replace('y=x','y=y'),
        pair.replace('x,x','x,z'),base.replace('{add','{bind x=2 add'),
        ...['if','while','return'].map(name=>pair.replace('y=x',name+'=x'))];
      for (const text of rejected) {
        assert.deepEqual(compile(Buffer.from('system art main()->Int { '+text+' }')),{status:2,bytes:Buffer.alloc(0)});
        assert.equal(oracle(Buffer.from(text),false,n,family).status,2);
      }
      const invalid=['',base+'!',base.slice(9),base.replace('x=1','x=2147483648'),
        pair.replace('y=x','y=-2147483649'),pair.replace('y=x','y=add(x,1)'),pair.replace('y=x','y=eq(1,1)'),
        pair.replace('y=x','y=x bind z=y'),pair.replace('y=x','y==x'),pair.replace('y=x','Y=x'),
        pair.replace('y=x','1=x'),pair.replace('y=x','abcdefg=x'),base.replace('add(x,x)',''),
        base.replace('eq(1,2)','1'),base.replace('eq(1,2)','eq(x,x)'),base.replace('add(x,x)','add(x,1)'),
        base.replace('add(x,x)','add(x,x) add(x,x) add(x,x)'),base.replace('return x','return 1'),
        outerStatement(outerFixtures[6]).replace('return y','return z'),
        ...['if','{','}','else','return','return x'].map(part=>base.replace(part,''))];
      for (const text of invalid) assert.deepEqual(oracle(Buffer.from(text),false,n,family),{status:2,bytes:Buffer.alloc(0)},text);
      cases.push(...outerFixtures.map(outerStatement),...rejected.slice(3),...invalid,base.padStart(256));
    }
    for (const text of cases) for (const error of [false,true]) {
      const {status,bytes}=check(text,error);
      if (text===duplicate) assert.equal(status,n<17?6:2);
      if (text===missing) assert.equal(status,n<24?6:2);
      if (text===late) assert.equal(status,error && n>=58?3:n<60?6:2);
      if (text===base || text===pair) assert.equal(status,error && n>=(text===base?44:58)?3:n<(text===base?46:61)?6:0);
      if (n===256 && !error && text===outerStatement(outerFixtures[4])) assert.equal(bytes.length,195);
    }
    if (n===256) {
      const max=outerStatement(outerFixtures[4]);
      assert.equal(check(outerStatement(outerFixtures[5]),false,true).bytes.length,194);
      assert.deepEqual(check(max,false,true),{status:2,bytes:Buffer.alloc(0)});
      assert.deepEqual(check(max,true,true),{status:3,bytes:Buffer.alloc(0)});
      assert.deepEqual(check(max+' ',true,true),{status:3,bytes:Buffer.alloc(0)});
      assert.deepEqual(check(max+'! ',true,true),{status:2,bytes:Buffer.alloc(0)});
      assert.deepEqual([runs,traps],[12,6]);
    }
    console.log('Native outer sequence',n,counts,runs,traps);
    return;
  }
  if (dual) {
    const base='if eq(1,2){bind x=1 bind y=2 add(x,y)}else{bind x=3 bind y=4 add(y,x)}return 1';
    const copy=base.replace('y=2','y=x'),duplicate=base.replace('y=2','x=2');
    const missing=base.replace('add(x,y)','add(z,y)'),cut=base.split('}')[0];
    const cases=[base,copy,duplicate,missing,cut];
    if (n===256) {
      const rejected=[duplicate,missing,base.replace('x=1','x=y'),base.replace('y=2','y=y'),
        base.replace('x=3','z=3'),base.replace('y=4','y=u'),base.replace('y=4','x=4'),
        base.replace('return 1','return y'),base.replace('return 1','return x'),
        base.replace('x=1','x=1 if eq(1,1){bind x=1}else{}'),
        ...['if','while','return'].map(name=>base.replace('y=2',name+'=2'))];
      for (const text of rejected) {
        assert.deepEqual(compile(Buffer.from('system art main()->Int { '+text+' }')),{status:2,bytes:Buffer.alloc(0)});
        assert.equal(oracle(Buffer.from(text),false,n,family).status,2);
      }
      cases.push(...dualFixtures.map(dualStatement),...rejected.slice(2),'',base+'!',base.padStart(256),
        base.replace('eq(1,2)','1'),base.replace('x=1','x=2147483648'),base.replace('y=4','y=-2147483649'),
        base.replace('y=2','y=eq(1,1)'),base.replace('y=2','y=add(x,1)'),base.replace('y=2','y = x'),
        base.replace('y=2','y=2 bind z=3'),base.replace('y=2','y==2'),base.replace('y=2','abcdefg=2'),
        base.replace('y=2','1=2'),base.replace('y=2','Y=2'),base.replace('x,y','1,y'),
        base.replace('y,x','y,1'),base.replace('bind y=2 ',''),base.replace('add(y,x)',''),
        ...['if','{','}','else','return','return 1'].map(part=>base.replace(part,'')));
    }
    for (const text of cases) for (const error of [false,true]) {
      const {status}=check(text,error);
      if (text===duplicate) assert.equal(status,n<22?6:2);
      if (text===missing) assert.equal(status,n<30?6:2);
      if (text===cut) assert.equal(status,error && n>=32 ? 3 : n<34 ? 6 : 2);
      if (text===base || text===copy) assert.equal(status,n<(text===base?73:74)?6:error?3:0);
    }
    if (n===256) {
      const max=dualStatement(dualFixtures[6]);
      assert.equal(check(dualStatement(dualFixtures[7]),false,true).bytes.length,169);
      assert.deepEqual(check(max,false,true),{status:2,bytes:Buffer.alloc(0)});
      assert.deepEqual(check(max,true,true),{status:3,bytes:Buffer.alloc(0)});
      assert.deepEqual(check(max+' ',true,true),{status:2,bytes:Buffer.alloc(0)});
      assert.deepEqual([runs,traps],[12,6]);
    }
    console.log('Native two-local branch',n,counts,runs,traps);
    return;
  }
  if (arms) {
    const minimal='if eq(1,2){bind x=1 add(x,2)}else{bind x=3 add(x,4)}return 1';
    const cases=[minimal,minimal.replace('eq','lt').replace('x=1','x =1')];
    if (n===256) {
      const refused=[
        minimal.replace('x=1','x=x'),minimal.replace('x=1','x=1 bind x=1'),
        minimal.replace('x=1','x=1 if eq(1,1){bind x=1}else{}'),
        minimal.replace('x=3','y=3'),minimal.replace('add(x,2)','add(y,2)'),
        minimal.replace('return 1','return x'),
        ...['if','while','return'].map(name=>minimal.replace('x=1',name+'=1')),
      ];
      for (const text of refused) {
        assert.deepEqual(compile(Buffer.from('system art main()->Int { '+text+' }')),{status:2,bytes:Buffer.alloc(0)});
        assert.equal(oracle(Buffer.from(text),false,n,family).status,2);
      }
      cases.push(...armsFixtures.map(boundStatement),...refused,'',minimal+'!',minimal.padStart(256),
        minimal.replace('eq(1,2)','1'),minimal.replace('x=1','x=2147483648'),
        minimal.replace('x=3','x=-2147483649'),minimal.replace('x=3','x=eq(1,1)'),
        minimal.replace('x=1','x=add(1,1)'),minimal.replace('x=1','a =-1').replace('x,2','a,2'),
        minimal.replace('x=1','x=1 bind z=2'),minimal.replace('x=1','x==1'),
        minimal.replace('x=1','abcdefg=1'),minimal.replace('x=1','1=1'),
        minimal.replace('x=1','X=1'),minimal.replace('x,4','1,4'),
        minimal.replace('add(x,2)','x'),minimal.replace('x,2','x,x'),
        minimal.replace('x,4','x,2147483648'),minimal.replace('x,4','x,-2147483649'),
        ...['if','{','}','else','return','return 1'].map(part=>minimal.replace(part,'')));
    }
    for (const text of cases) for (const error of [false,true]) check(text,error);
    if (n===256) {
      const max=boundStatement(armsFixtures[6]);
      assert.equal(check(boundStatement(armsFixtures[7]),false,true).bytes.length,159);
      assert.deepEqual(check(max,false,true),{status:2,bytes:Buffer.alloc(0)});
      assert.deepEqual(check(max,true,true),{status:3,bytes:Buffer.alloc(0)});
      assert.deepEqual(check(max+' ',true,true),{status:2,bytes:Buffer.alloc(0)});
      assert.deepEqual([runs,traps],[8,4]);
    }
    assert.deepEqual([counts[0],counts[2],counts[3],counts[6]],
      n===256 ? [12,60,16,0] : n<49 ? [0,0,0,4] : n===49 ? [1,0,1,2] : [2,0,2,0]);
    if (n>=19 && n<=22) {
      // The failed lookup needs tick 20. At truncated EOF the scan
      // can report a read error before leave charges tick 22.
      const miss=minimal.replace('x,2','y,2'),truncated=minimal.split('}')[0];
      assert.deepEqual([miss,truncated].flatMap(t=>[false,true].map(e=>check(t,e).status)),
        [[6,6,6,6],[2,2,6,6],[2,2,6,3],[2,2,2,3]][n-19]);
    }
    console.log('Native scoped branch',n,counts,runs,traps);
    return;
  }
  const minimal='if eq(1,2){1}else{2}return 1';
  const cases=[minimal,'if lt(1,2){1}else{2}return -1'];
  if (n===256) cases.push(...choiceFixtures.map(statement),'',minimal+'!',minimal.padStart(256),
    ...['1','add(1,2)','eq(1,lt(1,2))','lt(mul(add(1,2),3),4)','eq(1,2147483648)','eq(1,)',
      'get(15)','true'].map(test=>minimal.replace('eq(1,2)',test)),
    ...['','eq(1,2)','add(lt(1,2),1)','add(1,mul(1,sub(1,2)))','1 2','bind x=1','x','if','-2147483649']
      .flatMap(arm=>['{1}','{2}'].map(slot=>minimal.replace(slot,'{'+arm+'}'))),
    ...['if','{','}','else','return','return 1'].map(part=>minimal.replace(part,'')),
    minimal+' 1',minimal+'a',minimal.slice(0,-1)+'lt(1,2)',minimal.slice(0,-1)+'-');
  for (const text of cases) for (const error of [false,true]) check(text,error);
  if (n===256) {
    const max=statement(choiceFixtures[6]);
    assert.equal(check(statement(choiceFixtures[7]),false,true).bytes.length,233);
    assert.deepEqual(check(max,false,true),{status:2,bytes:Buffer.alloc(0)});
    assert.deepEqual(check(max,true,true),{status:3,bytes:Buffer.alloc(0)});
    assert.deepEqual(check(max+' ',true,true),{status:2,bytes:Buffer.alloc(0)});
    assert.deepEqual([runs,traps],[8,4]);
  }
  assert.deepEqual([counts[0],counts[2],counts[3],counts[6]],
    n===256 ? [11,68,19,0] : n<21 ? [0,0,0,4] : [2,0,2,0]);
  console.log('Native typed branch',n,counts,runs,traps);
}

function prepare(src,compilerBytes,slice,mode=false) {
  const returns=mode==='result',init=returns || mode==='init',lookup=init || mode==='lookup',outer=lookup || mode==='outer',dual=outer || mode==='dual',arms=dual || mode==='arms',choice=arms || mode==='choice',typed=choice || mode==='typed',nested=typed || mode===true;
  const profile=returns?'result':init?'init':outer?'outer':dual?'dual':arms?'arms':choice?'choice':typed?'typed':nested?'nested':'arith',size=returns?14353:init?14331:outer?14411:dual?13940:arms?13335:choice?10483:typed?8587:nested?7363:7289;
  assert.equal(digest(src),'17f5cf7425a112e4391dccf6927462a849cc42d6a42815cb01d408a691f3c26a');
  assert.equal(digest(slice),'f38b7c4f9c72d92f8b5dcf16533909eced6381391dfbda18fa78d70a9ee100c0');
  assert.equal(digest(compilerBytes),'718027c77e482e47bac1174423b46d4220e126ee210705e6cf575cbde853f895');
  const lines=src.toString().split('\n');
  // In the nested profile the operand calls enter expr itself.
  // The typed profile also retains the comparison arms and system return guard.
  // The outer driver requires the same EOF guard as compiler main.
  // Reuse the two-slot scope and move local/value ahead of
  // expr for backward resolution. A bare name can occupy slot five,
  // but an operator in that slot must fail before descending.
  const scope=dual ? require('./arm-source').dual(lines,outer,init) : arms ? require('./arm-source')(lines) : [];
  const split=lookup ? scope.indexOf(lines[263]) : 0;
  if (lookup) assert(split>0);
  const ceiling=lookup ? 'if lt(get(14),sp()) { bad() } else {}' :
    choice ? 'if lt(sp(),get(14)) {} else { bad() }' : 'if lt(sp(),2) {} else { bad() }';
  const driver=n=>['system limit '+n,...lines.slice(1,55),...lines.slice(87,103),
    ...lines.slice(55,71),...lines.slice(103,109),
    ...lines.slice(178,191),...(nested ? [] : [...lines.slice(272,275),'bad() } return 0 }']),
    ...lines.slice(71,79),...lines.slice(122,126),...lines.slice(150,155),...lines.slice(typed?158:160,166),
    ...scope.slice(0,split),
    ...(nested ? [...lines.slice(272,275),...(lookup?[]:[ceiling])] :
      ['art main()->Int { bump() scan()']),lines[277].split('else { ')[1].split(' }')[0],
    ...(lookup ? [lines[293].slice(2),ceiling,...lines.slice(294,296)] : lines.slice(293,296)),
    'if add(add(eq(top(),1412),eq(top(),20386)),eq(top(),14252)) {} else { '+
      (typed?'if add(eq(top(),433),eq(top(),660)) {} else { bad() }':'bad()')+' }',
    ...lines.slice(296,typed?299:298),'} else { bad() }',lines[334],lookup ? lines[335].trim() : '} else { bad() }',lines[337],
    // Cell 14 sets the expression ceiling above each saved control
    // stack. The local profiles call leave before either scope exits.
    ...(choice ? [' } return 0 }',...lines.slice(79,87),...scope.slice(split),
      outer ? 'art main()->Int { bump() begin()' : 'art main()->Int { bump() scan()',
      'if eq(tok(),550) {} else { bad() }',lines[385],
      'put(14,4)',lines[386].replace('truth()', 'truth() if eq(get(60),63) {} else { bad() }'),
      lines[388].replace('body() leave()', 'put(14,5) '+(outer ? 'list()' : dual ? 'group() leave()' : arms ? 'stmt() leave()' : 'expr() scalar()')),
      lines[390],...lines.slice(395,398),
      lines[398].replace('body() leave()', 'put(14,3) '+(outer ? 'list()' : dual ? 'group() leave()' : arms ? 'stmt() leave()' : 'expr() scalar()')),
      // decl checks the result tag before leave. For an Int result
      // scalar() performs that check without a signature table.
      returns ? lines[484].split('body() ')[1].replace(' expr()', ' put(14,2) expr() scalar() leave()') :
      outer ? 'if eq(tok(),609900366) { scan() } else { bad() } put(14,2) ref() leave()' : 'if eq(tok(),609900366) { scan() } else { bad() } number()',lines[514]] :
      typed ? [' } return 0 }','art main()->Int { bump() scan()',lines[513],lines[514]] :
      nested ? [' } return 0 }','art main()->Int { bump() scan() expr()'] : []),
    lines[520].trim(),'return tok() }'].join('\n');
  const source=Buffer.from(require('./dispatch-check').compiler(slice,lines,profile));
  assert.equal(digest(source),returns ? '1404b2eb963203e2aeb1021ba6eb33fe424cbce4ae6a4e609696b3fec2916467' : init ? '9ca2ccbe05aa9a408846cb6afb28322963e7d986e8a002a1c28b5aefe8e976fd' : outer ? 'e8097384d6f807373ce30415334eb4231ca49c961f8e5f62503d51a3d3a83877' : dual ? 'e85c870a47a93c573b2584216b76eac686abb95d5db3fcd345ded89f4d58879b' : arms ? '1f5d27624819d9d5f1f676f95b8a1578bf5384895ffcd5dba1e64960b889cf3f' : choice ? 'd763bd3ffd2dc35e81218c46df00e66f2c000d560dd1f745a7c8dcfac882e461' : typed ? '0f29ab3eb3b8f1a79165416a8097d9da0cbd4b72331d3c434b3016b8742e50a2' :
    nested ? '05a086d2cffc5bb5fedefcf3bf2818c61eeee03a5a64a52f6f73882316928c24' :
    'c313da3a8abf921800aaa3dfe762a44a9f59c3b4a81f9fab07f6de7e7706b417');
  const hosted=decode(compilerBytes,true);
  const {status,bytes}=hosted(source);
  assert.equal(status,0);
  assert.equal(digest(bytes),returns ? '3788f12ddf21514dfee2a97f50fa5e690b2cd469339a06d482a9ac43e6642500' : init ? '9fc914e38b71acc6086277c3ab2ca87b86fe9b2022c07f2358432ea5932ccb56' : outer ? 'ed41ee35e3dd082a4496403ac8b95d8eb6471a9ac6b1fad0e0be03af18ad27e1' : dual ? 'b111d3d4e70229fc1eb0fce8f60b5d28259e773bfe5eea479edc36e88ecc83b8' : arms ? 'd83fefb74f205fa7434b02280f2bede01394fb64f83055303666991d247a4dfe' : choice ? 'd0bfb86f20ea678ecba531cee309edb5f284aa5d67752f68ae35c8f7cb0e685d' : typed ? '31ea363d7e33b53d72eb78777f8da061bfc8e2f0f574dc2394790b0c302d46da' :
    nested ? 'e6811df72aff4f2711516175ea3b6bce8bc1b9212523104e22f0aeb5182fb0a7' :
    'f7adb9a407fcce99245f637938a6107bb36c1c3c6a8f9ed259b4a8ee30c4f623');
  stack.checkAssembly(source,bytes,'tokcell');
  const restricted=decode(bytes,true);
  const rows=(returns ? [0,49,50,51,52,53,54,55,56,67,68,69,70,71,72,73,81,82,83,84,256] : init ? [0,10,11,16,17,23,24,25,49,50,51,52,63,64,66,67,68,70,71,256] : outer ? [0,16,17,23,24,43,44,45,46,57,58,59,60,61,255,256] : dual ? [0,21,22,29,30,32,33,34,72,73,74,255,256] : arms ? [0,19,20,21,22,47,48,49,50,255,256] : choice ? [0,1,2,3,4,19,20,21,22,255,256] : budgets).map(n=>{
    const input=Buffer.from(driver(n));
    assert.equal(input.length,(returns?7401:init?7391:outer?7420:dual?7168:arms?6811:choice?5422:typed?4566:nested?4060:4026)+String(n).length);
    const ref=hosted(input);
    assert.equal(ref.status,0);
    assert.equal(ref.bytes.length,size);
    assert.deepEqual(restricted(input),ref);
    stack.checkAssembly(input,ref.bytes,profile);
    return {input,n,ref};
  });
  const base=driver(256),small=base.replace(/\s+/g,' ');
  const bad=[base+' ',driver(257),small.replace('limit 256',''),small.replace('limit 256','limit -1'),
    ...['11','12','10','-1','ch()'].map(key=>small.replace('get(9)','get('+key+')')),
    small.replace('put(6,0)','put(11,0)'),small.replace('put(9,','put(10,'),
    small.replace('4096,pc()', '4097,pc()'),small.replace('4096,pc()', '4096,ch()'),
    small.replace('4096,get(5)','4096,get(4)'),small.replace('4099,get(5)','4100,get(5)'),
    small.replace('4098,get(5)','4097,get(5)'),small.replace('4096,pc()','-1,pc()'),
    small.replace('emit() imm()', 'imm()'),small.replace('emit() imm()', 'emit() emit() imm()'),
    small.replace('word() return','return'),
    small.replace('return tok()', 'return tok(1)'),small.replace('return tok()', 'return 0'),
    small.replace('put(60,0)','put(61,0)'),small.replace('put(71,1)','put(72,1)'),
    small.replace('emit() expr()', 'expr()'),small.replace('expr() numarg()', 'expr()'),
    small.replace('add(100,sp())','add(99,sp())'),small.replace('add(99,sp())','add(100,sp())'),
    small.replace('add(99,sp())','add(99,pc())'),small.replace('add(100,sp())','add(100,ch())'),
    small.replace('put(8,tok())','put(8,0)'),small.replace('pop() ',''),
    ...(nested ? [small.replace(ceiling,''),
      small.replace('expr() numarg()', 'expr(1) numarg()'),
      small.replace('expr() numarg() binary()', 'bad() numarg() binary() binary()')] : []),
    ...(typed ? [small.replace('put(60,63)','put(62,63)'),small.replace('get(71)','get(72)'),
      small.replace('expr() truth()','expr()'),small.replace('if get(71) { bad() } else {}','')] : []),
    ...(choice ? [small.replace('put(14,4)','put(16,4)'),small.replace('put(15,pc())','put(16,pc())'),
      small.replace('put(5,top())','put(5,top(1))'),small.replace('push() scan()', 'push(1) scan()')] : []),
    ...(arms ? [small.replace('put(3700,top())',dual?'put(3702,top())':'put(3701,top())'),small.replace('get(3700)','get(3699)'),
      small.replace('get(40)',outer?'get(44)':'get(43)'),small.replace('put(42,0)',outer?'put(44,0)':'put(43,0)'),
      returns ? small.replace('scalar() leave()','scalar() leave(1)') :
      outer ? small.replace('ref() leave()','ref() leave(1)') : small.replace(dual?'group() leave()':'stmt() leave()', 'stmt() leave(1)')] : []),
    ...(dual ? [small.replace('get(3701)','get(3702)'),small.replace('put(3701,top())','put(3702,top())'),
      outer ? small.replace('{ stmt() }','{ stmt(1) }') : small.replace('stmt() stmt()','stmt() stmt(1)')] : []),
    ...(outer ? [small.replace('get(43)','get(44)'),small.replace('put(43,0)','put(44,0)')] : []),
    ...(returns ? [small.replace('expr() scalar() leave()','expr() leave()'),
      small.replace('expr() scalar() leave()','expr() scalar()'),
      small.replace('expr() scalar() leave()','expr(1) scalar() leave()')] : []),
    ...(init ? [small.replace('put(14,3) expr() scalar()','expr() scalar()'),
      small.replace('put(14,3) expr() scalar()','put(14,3) expr()'),
      small.replace('put(14,3) expr() scalar()','put(14,3) expr(1) scalar()')] : []),
    small+' art f()->Int{return 0}',small.slice(0,-1)].map(text=>{
      assert.notEqual(text,small);
      const input=Buffer.from(text);
      const ref=restricted(input);
      assert.deepEqual(ref,{status:2,bytes:Buffer.alloc(0)},text);
      return {input,ref};
    });
  assert.equal(bad.length,returns ? 61 : init ? 58 : outer ? 55 : dual ? 53 : arms ? 50 : choice ? 45 : typed ? 41 : nested ? 37 : 34);
  // Compare every byte without constructing a full binary diff for
  // every intentionally damaged driver.
  const validate=(image,expected)=>assert(Buffer.isBuffer(image) && image.equals(expected));
  if (nested) {
    // Equal-length changed guards compile, but can never enter the ELF gate.
    for (const replacement of ['1','3']) {
      const changed=restricted(Buffer.from(choice ? base.replace('put(14,4)','put(14,'+replacement+')') : base.replace('lt(sp(),2)','lt(sp(),'+replacement+')')));
      assert.equal(changed.status,0);
      assert.throws(()=>validate(changed.bytes,rows.at(-1).ref.bytes),assert.AssertionError);
    }
  }
  for (let i=0;i<size;i++) {
    const image=Buffer.from(rows[0].ref.bytes);
    image[i]^=1;
    assert.throws(()=>validate(image,rows[0].ref.bytes),assert.AssertionError);
  }
  function verify(dir) {
    for (const stage of ['stage2','stage3'])
      assert.deepEqual(fs.readFileSync(join(dir,profile+'.'+stage)),bytes);
    stack.linked(dir,bytes,profile);
    const images=[];
    for (const {input,n,ref} of [...bad,...rows]) {
      const r=spawnSync('./'+profile,[],{cwd:dir,input,timeout:3000,maxBuffer:returns?14353:init?14331:outer?14411:dual?13940:arms?13335:choice?10483:typed?8587:8192,
        env:{PATH:'/usr/bin:/bin',LC_ALL:'C'}});
      if (r.error) throw r.error;
      assert.deepEqual([r.status,r.stderr.length],[ref.status,0]);
      validate(r.stdout,ref.bytes);
      if (ref.status) continue;
      if (choice) choiceWitness(r.stdout,ref.bytes,n,hosted,mode);
      else (typed?typedWitness:nested?nestedWitness:witness)(r.stdout,ref.bytes,n,hosted);
      images.push(r.stdout);
    }
    console.log('Native '+(lookup?mode:profile),images.length,'images,',bad.length,'empty rejections');
    return images;
  }
  return {source,verify};
}
module.exports={prepare,oracle};
