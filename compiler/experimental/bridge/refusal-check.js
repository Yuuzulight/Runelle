'use strict';

// Only fixed trees constructed here can reach the linker. Source, prefix,
// cost and GNU assembly are derived independently of the native components.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {execFileSync,spawnSync}=require('node:child_process');
const {assembly}=require('../reference');
const {envelope}=require('./locals');
const env={PATH:'/usr/bin:/bin',LC_ALL:'C'};
const overflow=2147483648,limit=2147483650,refused=2147483651;
const bad=['abort',2],call=i=>['call',i],fail=call(0);
const name=i=>(i>=26?'z':'')+String.fromCharCode(97+i%26);
function source(x) {
  if (Number.isInteger(x)) return String(x);
  const [op,a,b,c]=x;
  if (op==='call') return name(a)+'()';
  if (op==='if') return 'if '+source(a)+'{'+source(b)+'}else{'+source(c)+'}';
  return op+'('+x.slice(1).map(source).join(',')+')';
}
function program(defs,result) {
  return 'system '+defs.map((x,i)=>'art '+name(i)+'()->Int{return '+source(x)+'} ').join('')+'return '+source(result);
}
function prefix(x) {
  if (Number.isInteger(x)) {
    const b=Buffer.alloc(5);
    b.writeInt32LE(x,1);
    return [...b];
  }
  if (x[0]==='get' && x[1]===2) return [19];
  if (x[0]==='put' && x[1]===2) return [20,x[2]];
  if (x[0]==='read') return [16];
  if (x[0]==='put') return [17+x[1],...prefix(x[2])];
  if (x[0]==='get') return [14+x[1]];
  if (x[0]==='abort') return [13];
  if (x[0]==='call') return [4,x[1]];
  return [{add:1,sub:2,mul:3,if:6,lt:7,eq:8,numeric:21}[x[0]],...x.slice(1).flatMap(prefix)];
}
function reference(defs,result,cells) {
  let fuel=10000;
  function block(statements) {
    for (const stmt of statements) {
      if (stmt[0]==='guard') block(visit(stmt[1])?stmt[2]:stmt[3]);
      else if (stmt[0]==='loop') {
        let entries=0;
        while (visit(stmt[1])!==0) {
          assert(++entries<=2500);
          visit(stmt[2]);
        }
      } else visit(stmt);
    }
  }
  function visit(x) {
    if (x[0]==='body') {
      block(x[1]);
      return visit(x[2]);
    }
    if (!fuel--) throw limit;
    if (Number.isInteger(x)) return x;
    const [op,a,b,c]=x;
    if (op==='call') return visit(defs[a]);
    if (op==='read') return cells.read();
    const left=visit(a);
    if (op==='get') return cells.get(left);
    if (op==='abort') { assert.equal(left,2);throw refused; }
    if (op==='if') return visit(left?b:c);
    const right=visit(b);
    if (op==='put') return cells.put(left,right);
    if (op==='lt') return left<right;
    if (op==='numeric') return Number(left===right);
    if (op==='eq') return left===right;
    const n=op==='add'?left+right:op==='sub'?left-right:left*right;
    if (n< -2147483648 || n>2147483647) throw overflow;
    return n;
  }
  try { return visit(result); }
  catch (fault) { assert([limit,overflow,refused].includes(fault) || (cells?.read && fault===2147483652));return fault; }
}
function listing(trees) {
  function ir(x) {
    if (Number.isInteger(x)) return ['const','Int',x];
    if (x[0]==='numeric') return ['eq','Int',null,x.slice(1).map(ir)];
    if (x[0]==='read') return ['call','Int','Read',[]];
    if (x[0]==='put') return ['call','Int','Put'+x[1],[['call','Int','Index',[]],ir(x[2])]];
    if (x[0]==='get') return ['call','Int',['First','Second','Expected'][x[1]],[]];
    if (x[0]==='abort') return ['call','Int','Stop',[]];
    if (x[0]==='call') return ['call','Int',x[1],[]];
    return [x[0],['lt','eq'].includes(x[0])?'Bool':'Int',null,x.slice(1).map(ir)];
  }
  // Replace the private symbolic marker only. GNU as resolves every exit.
  return assembly(trees.map(x=>[[],'Int',ir(x)]))
    .replaceAll('call FFirst\n.byte 0x48,0x81,0xc4\n.long 0','dec r11d\n{disp32} js limit\nmov eax,edi')
    .replaceAll('call FSecond\n.byte 0x48,0x81,0xc4\n.long 0','dec r11d\n{disp32} js limit\nmov eax,esi')
    .replaceAll('call FExpected\n.byte 0x48,0x81,0xc4\n.long 0','dec r11d\n{disp32} js limit\nmov eax,r10d')
    .replaceAll('call FStop\n.byte 0x48,0x81,0xc4\n.long 0',
      'dec r11d\n{disp32} js limit\nmov eax,2147483651\n{disp32} jmp done');
}
// Complete linked image identities, in immutable fixture order.
const pins=[
  'c084bae1411e03484568bc756279392218089443afdc40b22b3a18c6eb09cbe3',
  '8789f84e991131b391a3d0908ef567e7dbab8cde7c32625cbe780d07f3795717',
  '035b2ffd616f8b5f0516c9013aeab12a5ea1e2dea87bd77de1d6244a49226c63',
  '96fa7e93ad60418b5b7ace0e67f7e647c732f8f2f81d60c90110f09ca0cf49a7',
  'd76fc7861b1782a19ec4b17b6fb5d48a2abbb43d29e3d9ad47c799ee31bb272d',
  'e0f07177cd5dad1d6e6e2330406f882412543cb237de6108f9e3b6058a34be53',
  '4d00423127e7562a15d3aae8029c2faa95feef496e798af70f51a8d681cd85f5',
  'ce749944cb9760b32e0c9dc084edab839c82b5929ac67cffac1196047e56eecf',
  'de83a76394fe4252e08e2ec1e4c6027686b61fcdd96e9688da3e000b34884cb1',
  '87fe23088dddb2b9964e3d648c5a8b2bd51ebe786f490a0b786c9ce2636c87b8',
  'ade425b854007c1f54cc8f93af1ce2f1e76b0e90a6f72340c87a6d3c6c33b4b8',
  '7746db1c0cf5c4a743f6a6fc324cdd570aca7419c30d4a31fd4fe3f1b7fc1593',
  '0a9fdab88a3684ed68827b08f71a187265f270f18f8983a3b1d3661ebffa00a8',
  'e01f78a31700ae2ddb77d71338d60fa01f7e0026aaf3bc5651a543d4ecfd863f',
  '9df93387ce6140bdc54bd76c4da6505a1def24e3741e6086c76518bf58e85dcc',
];
function runner(dir,cells=false,state=null) {
  const tool=(cmd,args,input)=>execFileSync(cmd,args,{input,cwd:dir,env:{...env,TMPDIR:dir},timeout:5000});
  const read=file=>fs.readFileSync(join(dir,file));
  tool('cc',['-x','c','-c','-o','host.o','-'],state?state.host:cells?require('./cells-check').host:`
#include <stdint.h>
#include <stdio.h>
extern int64_t execute(void);
int main(void) {
  int64_t n = execute();
  if (n == INT64_C(2147483651)) return 2;
  return fwrite(&n,sizeof n,1,stdout) == 1 ? 0 : 3;
}`);
  return (asm,object,expected,index)=>{
    tool('as',['--64','-o','ref.o'],asm);
    assert.match(tool('readelf',['-r','ref.o']).toString(),/There are no relocations/);
    tool('objcopy',['-O','binary','-j','.text','ref.o','code']);
    const code=read('code');
    assert(code.length>69 && code.length<=1557);
    const ref=envelope(code.subarray(69),code.readInt32LE(17)-48);
    assert.deepEqual(ref.subarray(480),code);
    const validate=obj=>assert.deepEqual(obj,ref);
    validate(object);
    for (const at of [0,16,160,424,497,549,object.length-2]) {
      const broken=Buffer.from(object);
      broken[at]^=1;
      assert.throws(()=>validate(broken));
    }
    fs.writeFileSync(join(dir,'scalar.o'),object);
    assert.match(tool('readelf',['-r','scalar.o']).toString(),/There are no relocations/);
    if (state?.edges) state.edges(tool('objdump',['-d','--no-show-raw-insn','scalar.o']).toString(),object,validate);
    tool('cc',['host.o','scalar.o','-Wl,-z,noexecstack,--fatal-warnings','-o','result']);
    const info=tool('readelf',['-WSsld','result']).toString();
    assert.match(info,/GNU_STACK.* RW /);
    assert(!/LOAD.*RWE|TEXTREL|RPATH|RUNPATH/.test(info));
    assert.deepEqual([...info.matchAll(/NEEDED.*?\[(.*?)\]/g)].map(m=>m[1]),['libc.so.6']);
    const sym=info.match(/^\s*\d+:\s+([0-9a-f]+)\s+(\d+)\s+FUNC\s+GLOBAL\s+DEFAULT\s+(\d+)\s+execute$/m);
    const sec=info.match(/^\s*\[\s*(\d+)\] \.text\s+PROGBITS\s+(\w+)\s+(\w+)\s+(\w+)\s+00\s+AX\s/m);
    assert(sym && sec && sym[3]===sec[1] && Number(sym[2])===code.length);
    const delta=parseInt(sym[1],16)-parseInt(sec[2],16);
    assert(delta>=0 && delta+code.length<=parseInt(sec[4],16));
    const offset=parseInt(sec[3],16)+delta,exe=read('result');
    const check=file=>assert.deepEqual(file.subarray(offset,offset+code.length),code);
    check(exe);
    const broken=Buffer.from(exe);
    broken[offset+58]^=1;
    assert.throws(()=>check(broken));
    if (state) state.disassembly(tool('objdump',['-Mintel','--no-show-raw-insn','--disassemble=execute','result']).toString(),asm);
    if (cells) {
      // Recheck the private input register contract on the linked text.
      // The exact GNU assembly comparison above excludes implicit clobbers.
      const dis=tool('objdump',['-Mintel','--no-show-raw-insn','--disassemble=execute','result']).toString();
      const uses=dis.split('\n').filter(s=>/\b(?:[re]?[ds]i|[ds]il)\b/.test(s));
      assert(uses.every(s=>/^\s*[0-9a-f]+:\s+mov\s+eax,e[ds]i$/.test(s)));
      assert.deepEqual(uses.map(s=>s.slice(-3)),[...asm.matchAll(/^mov eax,(e[ds]i)$/gm)].map(m=>m[1]));
    }
    const digest=require('node:crypto').createHash('sha256').update(exe).digest('hex');
    assert.equal(digest,state?state.pins[index]:cells?require('./cells-check').pins[index]:pins[index]);
    function execute(expected,args) {
      const run=spawnSync('/usr/bin/setpriv',['--no-new-privs','/usr/bin/prlimit','--cpu=1','--as=67108864',
        '--stack=2097152','--core=0','--fsize=0','--nofile=16','--','./result',...args],
        {cwd:dir,env,timeout:2000,killSignal:'SIGKILL',maxBuffer:64,stdio:['ignore','pipe','pipe']});
      if (run.error) throw run.error;
      const status=expected===refused?2:state && expected===2147483652?3:0;
      assert.equal(run.status,status);
      assert.equal(run.stderr.length,0);
      const values=status?[]:cells?expected:[expected];
      const output=Buffer.alloc(values.length*8);
      values.forEach((n,i)=>output.writeBigInt64LE(BigInt(n),8*i));
      assert.deepEqual(run.stdout,output);
    }
    if (state?.observe) {
      state.observe(tool('objdump',['-Mintel','--no-show-raw-insn','--disassemble=observe','result']).toString());
      expected.forEach((value,i)=>execute(value,[String(index),String(i)]));
    } else if (state) expected.forEach((value,i)=>execute(value,[String(i)]));
    else execute(expected,[]);
    if (state?.sweep && index===0) execute(257,['8']);
    return digest;
  };
}
function verify(dir,models,native,sources) {
  inventory(sources);
  const run=runner(dir);
  function compare(key,input,status=0) {
    const usage={},expected=models[key](input,false,usage);
    assert.equal(expected.status,status,input.toString().slice(0,120));
    if (status) assert.equal(expected.bytes.length,0);
    assert(usage.cells<=(key==='refusalParse'?492:2164) && usage.calls<=32 && usage.operands<=8);
    assert.deepEqual(native[key](input,status),expected.bytes);
    return expected.bytes;
  }
  const parse=(s,status)=>compare('refusalParse',Buffer.from(s),status);
  const pack=(p,status)=>compare('refusalRoot',Buffer.from(p),status);
  const over=['add',2147483647,1];
  const cases=[
    [[bad],fail,refused],[[bad],['add',7,fail],refused],
    [[bad,['mul',-1,fail]],['sub',5,call(1)],refused],
    [[bad],['if',['lt',-1,0],fail,over],refused],
    [[bad],['if',['eq',0,1],fail,-2147483645],-2147483645],
    [[bad],['if',['lt',1,0],fail,-2147483648],-2147483648],
    [[bad],['if',['eq',1,1],42,fail],42],
    [[bad],['add',over,fail],overflow],[[bad],['add',fail,over],refused],
    [[bad],['if',['eq',fail,0],1,2],refused]
  ];
  for (const n of [15,16]) cases.push([Array(n-1).fill(0).concat([bad]),call(n-1),refused]);
  // cost(call(i)) = 4*2^i - 2. Six terms sum to 2501 powers,
  // plus five adds and the outer add leaves exactly two visits.
  const defs=[0];
  for (let i=0;i<11;i++) defs.push(['add',call(i),call(i)]);
  const work=[11,8,7,6,2,0].map(call).reduce((a,b)=>['add',a,b]);
  cases.push([defs,['add',work,bad],refused],
    [[...defs,bad],['add',work,call(12)],limit],
    [[...defs,0],['add',work,call(12)],0]);
  assert.equal(cases.length,pins.length);
  const outputs=[];
  for (const [arts,result,expected] of cases) {
    const trees=[...arts,result];
    assert.equal(reference(arts,result),expected);
    const tree=parse(outputs.length===0?sources.parse.toString().split('\n',2).join('\n')+'\nreturn bad()':program(arts,result));
    assert.deepEqual(tree,Buffer.from([5,arts.length,...trees.flatMap(prefix)]));
    outputs.push(run(listing(trees),pack(tree),expected,outputs.length));
  }
  const base=program([bad],fail);
  for (const src of [sources.parse,sources.root,sources.snapshot]) {
    const header=src.toString().split('\n');
    assert.deepEqual(parse(header.slice(0,2).join('\n')+'\nreturn bad()'),parse(base));
    parse(header.slice(0,3).join('\n')+'\nreturn bad()',2);
  }
  assert.deepEqual(parse('system\nart bad()->Int{ return abort(2) }\nreturn bad()'),parse(base));
  for (const n of [8191,8192]) assert.deepEqual(parse(base.padEnd(n)),parse(base));
  // Static capacity controls only. A perfect four-level add has 31 nodes.
  const full=(n,last)=>n?['add',full(n-1,0),full(n-1,last)]:last;
  const deep=Array(14).fill(0).reduce(x=>['add',0,x],bad);
  for (const [a,b] of [[full(4,0),full(4,bad)],[0,deep]]) {
    const tree=parse(program([a],b));
    assert.deepEqual(tree,Buffer.from([5,1,...prefix(a),...prefix(b)]));
    assert(pack(tree).length<=2037);
  }
  const tooMany=full(4,bad);
  const invalid=[program([tooMany],tooMany),...['read','write','put','get'].map(id=>base.replace('art a','art '+id))];
  invalid.push(...['abort(0)','abort(1)','abort(3)','abort(-2)','abort(02)','abort(2,2)','abort()',
    'abort(add(1,1))','abort(a())','abort(2','read()','write(2)','get(0)','put(0,2)','missing()',
    'a()','2147483648','add(1,'.repeat(15)+'abort(2)'+')'.repeat(15)].map(x=>base.replace('abort(2)',x)));
  invalid.push(base.padEnd(8193),base.replace('system','program'),base.replace('art','fn'),
    base.replace('art a','art abort'),base+'!',program([call(1),bad],fail),
    program([bad,0],fail).replace('art b','art a'),program(Array(17).fill(0),0),
    sources.parse,sources.root,sources.snapshot);
  for (const s of invalid) parse(s,2);
  const rejected=[[5,1,...prefix(tooMany),...prefix(tooMany)],[5,0],[5,17],[2,1,13,4,0],[5,1,13],[5,1,13,4,1],[5,1,4,0,13],
    [5,1,13,13,0],[5,1,13,14],[5,1,13,5,0],[5,1,13,9,0],[5,1,13,10],
    [5,1,13,...prefix(Array(15).fill(0).reduce(x=>['add',0,x],bad))]];
  for (const x of rejected) pack(x,2);
  for (const tool of Object.values(native)) tool(null,3);
  console.log(outputs.length,'verified scalar executions,',invalid.length+3,'source and',rejected.length,'prefix refusals, two read faults');
  return outputs;
}
function verifyCells(dir,models,native,sources) {
  inventory(sources);
  return require('./cells-check').verify(models,native,sources,{
    runner:runner(dir,true),reference,program,listing,prefix
  });
}
function verifyState(dir,models,native,sources) {
  inventory(sources);
  const state=require('./scanner-state-check');
  return state.verify(models,native,sources,{
    runner:runner(dir,false,state),reference,program,listing,prefix
  });
}
function verifyBump(dir,models,native,sources) {
  inventory(sources);
  const state=require('./bump-check');
  return state.verify(models,native,sources,{
    runner:runner(dir,false,state),reference,listing,prefix
  });
}
function verifyEat(dir,models,native,sources) {
  inventory(sources);
  const state=require('./eat-check');
  return state.verify(models,native,sources,{
    runner:runner(dir,false,state),reference,listing,prefix
  });
}
function verifySpace(dir,models,native,sources) {
  inventory(sources);
  const state=require('./space-check');
  return state.verify(models,native,sources,{
    runner:runner(dir,false,state),reference,listing,prefix
  });
}
function verifyNext(dir,models,native,sources) {
  inventory(sources);
  const state=require('./next-check');
  return state.verify(models,native,sources,{
    runner:runner(dir,false,state),reference,listing,prefix
  });
}
function verifyStage(dir,models,native,sources) {
  inventory(sources);
  return require('./stage-check').verify(dir,models,native,sources,reference);
}
module.exports={verify,verifyCells,verifyState,verifyBump,verifyEat,verifySpace,verifyNext,verifyStage};

// Inventory only, after current-check and profiles pin all three inputs.
// Their expression nodes are calls and signed literals. Exclude signatures.
function inventory(sources) {
  for (const [key,size,count,nodes,aborts] of [
    ['parse',8174,41,1269,1],['root',8174,31,1433,1],['snapshot',31545,91,4434,2]
  ]) {
    const src=sources[key].toString('ascii');
    assert.equal(sources[key].length,size);
    const names=[...src.matchAll(/\bart ([a-z]+)\(\)\s*->\s*Int/g)].map(m=>m[1]);
    assert.equal(names.length,count);
    assert.equal(new Set(names).size,count);
    assert.equal(src.match(/\bart /g).length,count);
    assert.equal(src.match(/[a-z]+\s*\(|-?\d+/g).length-count,nodes);
    assert.equal(src.match(/abort\(2\)/g).length,aborts);
    assert.equal(src.match(/\babort\(/g).length,aborts);
    assert(names.includes('main'));
    // Existing tables would collide. Model disjoint tails above the old
    // state, including one extra offset for the scalar entry frame.
    assert(300+count>320 && 2100+count+1>2120);
    for (const [base,extra] of [[492,0],[2164,1]]) {
      const end=base+2*count+extra;
      assert(end<=65536);
      const index=(table,i)=>{
        assert(Number.isInteger(i) && i>=0 && i<count+(table===0?extra:0));
        return base+table*(count+extra)+i;
      };
      const cells=new Set();
      for (const t of [0,1]) {
        for (let i=0;i<count+(t===0?extra:0);i++) cells.add(index(t,i));
        for (const bad of [-1,count+(t===0?extra:0)]) assert.throws(()=>index(t,bad));
      }
      assert.equal(cells.size,end-base);
      assert.equal(Math.min(...cells),base);
      assert.equal(Math.max(...cells),end-1);
    }
  }
}
