'use strict';
// Closed fixtures. Only pinned LIV2 through LIV8 subsets reach linked execution.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const {decode}=require('./hosted');
const env={PATH:'/usr/bin:/bin',LC_ALL:'C'};
const zero='art f()->Int { return -7 } ';
const one='art f(a:Int)->Int { return 1 } ';
const two='art f(a:Int,b:Int)->Int { return 0 } ';
const unary=n=>'f('.repeat(n)+'1'+')'.repeat(n);
const binary=n=>'f(1,'.repeat(n)+'0'+')'.repeat(n);
const large=n=>one+'art g()->Int { return '+unary(8)+' } return '+unary(n);
const good=[
  zero+'return f()',one+'return f(-2147483648)',two+'return f(1,2147483647)',
  'art abc(a:Int,b:Int,c:Int)->Int { return 5 } return abc(1,2,3)',
  'art xyz(a:Int,b:Int,c:Int,d:Int)->Int { return 9 } return xyz(-1,2,3,4)',
  zero+'art long(x:Int)->Int { return f() } return long(f())',
  one+'art g()->Int { return f(f(-1)) } return f(g())',
  two+'art g(x:Int)->Int { return f(1,2) } return f(g(3),f(4,g(5)))',
  'art z()->Int { return 2 } art a()->Int { return 1 } return z()',
  'art a()->Int { return 1 } art z()->Int { return 2 } return z()',
  one+'return '+unary(42),two+'return '+binary(24),large(34),
  (zero+'return f()').padEnd(249),
];
// The unmodified compiler must also refuse each of these.
const invalid=[
  zero+zero+'return f()', 'art f()->Int { return g() } art g()->Int { return 1 } return f()',
  zero+'return g()',one+'return f()',zero+'return f(1)',two+'return f(1)',
  two+'return f(1,2,3)',one+'return f(1) f(2)',one+'return f(2147483648)',
  one+'return f(-2147483649)',one+'return f(g())',one+'return '+unary(43),
  'art f(x:Int,x:Int)->Int { return 1 } return f(1,2)',
  'art f(a:Int,b:Int,c:Int,d:Int,e:Int)->Int { return 1 } return 1',
  'art f(x:A)->Int { return 0 } return f(1)','art f()->A { return 0 } return f()',
  'art f(x Int)->Int { return 0 } return f(1)','art f()->Int { return 0 return f()',
  'art f()->Int { return 0 }','art add()->Int { return 0 } return add()',
  'art return()->Int { return 0 } return 1','art A()->Int { return 1 } return 1',
];
// These are valid bootstrap inputs outside the bounded direct profile.
const excluded=[
  'return 1',zero+'art g()->Int { return 2 } art h()->Int { return 3 } return h()',
  'art f()->Int { return f() } return 1',
  'art f(x:Int)->Int { return x } return f(1)',
  zero+'return add(1,2)',zero+'art main()->Int { return 1 }',
  two+'return '+binary(25),large(35),
];
// Exercise all ten formal positions as well as nontrivial caller frames.
const identity=excluded[3];
const reads=[identity];
for (let n=1;n<=4;n++) {
  const names=['aa','bb','cc','dd'].slice(0,n);
  const args=['-2147483648','2147483647','-71','0'].slice(0,n);
  for (const id of names)
    reads.push('art pick('+names.map(x=>x+':Int').join(',')+')->Int { return '+id+' } return pick('+args.join(',')+')');
}
reads.push(
  'art f(a:Int,b:Int)->Int { return a } art g(x:Int,y:Int)->Int { return f(y,x) } return g(-2,17)',
  'art f(a:Int,b:Int)->Int { return b } art g(a:Int,b:Int)->Int { return f(f(a,b),f(b,a)) } return g(12,-99)',
  'art f(x:Int)->Int { return x } art g(x:Int)->Int { return f(f(x)) } return f(g(f(-13)))',
  'art f(x:Int,y:Int)->Int { return y } art g(y:Int)->Int { return f(y,y) } return g(53)',
  'art f(x:Int)->Int { return x } art g(a:Int,b:Int,c:Int,d:Int)->Int { return f(c) } return g(1,2,-3,4)',
  'art f(x:Int)->Int { return x } art g(f:Int)->Int { return f(f) } return g(-19)',
  'art f(x:Int)->Int { return x } art g()->Int { return f(22) } return f(g())',
  'art f(x:Int)->Int { return x } return '+unary(42));
const badReads=[
  'art f(x:Int)->Int { return y } return f(1)',
  'art f(x:Int)->Int { return x } return x',
  'art f(x:Int)->Int { return x } art g()->Int { return x } return g()',
  'art f(x:Int,y:Int)->Int { return x } art g(x:Int)->Int { return f(x,y) } return g(1)',
  'art f(x:Int)->Int { bind x=1 return x } return f(1)',
  'art f(a:Int,b:Int,c:Int,a:Int)->Int { return a } return f(1,2,3,4)',
  'art f(a:Int)->Int { return a } return f(z,2147483648)',
  'art f(x:Int)->Int { return x() } return f(1)',
  'art f(x:Int)->Int { return x } return f(2147483648)',
  'art f(x:Int)->Int { return x } return '+unary(43),
];
const bindings=n=>'art f()->Int { '+Array.from({length:n},(_,i)=>
  'bind '+String.fromCharCode(97+i)+'='+i+' ').join('')+
  'return '+String.fromCharCode(96+n)+' } return f()';
const scopedCases=[
  'art f()->Int { bind x=-2147483648 return x } return f()',
  'art f(x:Int)->Int { bind y=x return y } return f(2147483647)',
  'art f()->Int { bind x=3 bind y=x bind z=5 return y } return f()',
  'art f(a:Int,b:Int)->Int { bind x=b bind y=a return x } return f(1,-7)',
  'art f(x:Int)->Int { return x } art g()->Int { bind a=f(11) bind b=f(a) return b } return g()',
  'art f(x:Int)->Int { bind y=x return y } art g(x:Int)->Int { bind y=f(x) return f(y) } return g(-4)',
  'art f(a:Int,b:Int)->Int { bind x=b return x } art g()->Int { bind y=8 return f(y,f(7,y)) } return g()',
  'art f(a:Int,b:Int)->Int { return a } art g(x:Int)->Int { bind y=f(x,2) bind z=f(y,x) return f(z,y) } return g(-13)',
  'art f()->Int { bind a=1 return a } art g()->Int { bind a=2 return a } return g()',
  'art f()->Int { bind a=1 return a } art g(a:Int)->Int { bind b=a return b } return g(9)',
  'art f()->Int { bind a = -8 bind b = a return b } return f()',
  bindings(8),bindings(9),
];
// Above the existing 96-byte linked fixture stack cap, compare data only.
const scopedData=[bindings(15),bindings(16)];
const scopedErrors=[
  'art f()->Int { bind x=x return x } return f()',
  'art f()->Int { bind x=y bind y=2 return x } return f()',
  'art f()->Int { bind x=1 bind x=2147483648 return x } return f()',
  'art f(x:Int)->Int { bind x=missing return x } return f(2)',
  'art f()->Int { bind x=1 return x } return x',
  'art f()->Int { bind x=1 return x } art g()->Int { return x } return g()',
  'art f()->Int { bind x=1 return x } art g()->Int { bind y=x return y } return g()',
  'art f()->Int { bind x=1 bind y=2147483648 return x } return f()',
  'art f()->Int { bind x=1 bind y=-2147483649 return x } return f()',
  'art f()->Int { bind x= return x } return f()',
  'art f()->Int { bind return=1 return 0 } return f()',
  one+'art g()->Int { bind a=f() return a } return g()',
  bindings(17),
];
const armPairs=[
  'bind b=a if b { bind c=b bind d=c } else { bind c=2 } bind c=b return c',
  'if a { bind b=a } else { bind c=a bind b=c } return a',
  'bind x=7 if a {} else { bind y=x } bind y=x return y',
  'bind x=a if a { bind y=x } else {} return x',
].flatMap(body=>[-1,0].map(n=>'art f(a:Int)->Int { '+body+' } return f('+n+')'));
const nestedLimit=n=>'art f()->Int { bind x=1 if x { '+Array.from({length:n-2},(_,i)=>
  'bind '+String.fromCharCode(97+i)+'=x ').join('')+
  'bind z='+String.fromCharCode(94+n)+' } else {} return x } return f()';
const blockCases=[...armPairs,
  ...[0,1].map(n=>'art f()->Int { if '+n+' { bind a=1 bind b=a } else { bind a=2 } bind a=-9 return a } return f()'),
  ...[0,1].map(n=>'art f(x:Int)->Int { return x } art g(a:Int)->Int { bind b=a if f(a) { bind x=f(b) } else { bind x=f(2) } return f(b) } return g('+n+')'),
  nestedLimit(9),
];
const blockData=[nestedLimit(15),nestedLimit(16)];
const wrap=body=>'art f(a:Int)->Int { bind b=a '+body+' } return f(1)';
const blockErrors=[
  wrap('if a { bind b=2147483648 } else {} return b'),
  wrap('if a {} else { bind a=missing } return b'),
  wrap('if a { bind c=b bind c=a } else {} return b'),
  wrap('if a { bind c=b } else { bind d=c } return b'),
  wrap('if a {} else { bind c=a } return c'),
  wrap('if a { bind c=b } else {} bind d=c return b'),
  wrap('if a { bind c=c } else {} return b'),
  wrap('if a { bind return=1 } else {} return b'),
  wrap('if a { bind c=2147483648 } else { bind d=e } return b'),
  wrap('if a {} else { bind d=-2147483649 } return b'),
  wrap('if a { bind c=1 } return b'),
  wrap('if a { bind c=b else {} return b'),
  wrap('if a { return b } else {} return b'),
  nestedLimit(17),
];
const adjacent=wrap('if a {} else {} if b {} else {} return b');
const blockExcluded=[
  wrap('if a { if a {} else {} } else {} return b'),
  wrap('if a {} else { if a {} else {} } return b'),
  adjacent,
  wrap('while a {} return b'),
];
const pairCases=[
  adjacent,
  ...[0,1].flatMap(a=>[0,-1].map(b=>
    'art f(a:Int,b:Int)->Int { bind x=a if x { bind t=x } else { bind t=b bind u=t } '+
    'bind t=b if t { bind z=x bind y=z } else { bind y=t } bind y=t return y } return f('+a+','+b+')')),
  ...[0,1].map(a=>'art f()->Int { if '+a+' { bind x=1 } else { bind x=2 } '+
    'if '+(1-a)+' { bind x=3 bind y=x } else { bind x=4 } bind x=-7 return x } return f()'),
  ...[0,1].map(a=>'art f(x:Int)->Int { return x } art g(a:Int)->Int { '+
    'if f(a) { bind x=f(a) } else {} bind x=f(-2) if f(x) {} else { bind y=a } return x } return g('+a+')'),
  'art f()->Int { if 1 {} else {} if 0 {} else {} bind x=3 return x } '+
    'art g()->Int { if 0 {} else {} if 1 {} else {} bind x=f() return x } return g()',
  nestedLimit(9).replace('return x','if x { bind z=x } else {} return x'),
];
const pairErrors=[
  wrap('if a { bind c=b } else {} if c {} else {} return b'),
  wrap('if a {} else { bind c=b } if b { bind d=c } else {} return b'),
  wrap('if a {} else {} bind c=a if b {} else { bind c=2147483648 } return b'),
  wrap('if a {} else {} if b { bind c=b bind c=a } else {} return b'),
  wrap('if a {} else {} if b { bind c=b } else {} return c'),
  wrap('if a {} else {} if b { bind return=1 } else {} return a'),
  wrap('if a { bind c=2147483648 } else {} if missing {} else {} return a'),
  wrap('if a {} else {} if b {} else { bind d=-2147483649 } return b'),
  wrap('if a {} else {} if b {} return a'),
  wrap('if a {} else {} if b {} else { bind d=b return b'),
  nestedLimit(17).replace('if x','if x {} else {} if x'),
];
const triple=wrap('if a {} else {} if b {} else {} if a {} else {} return b');
const pairExcluded=[
  ...blockExcluded.filter(s=>s!==adjacent),
  wrap('if a {} else {} if b { if a {} else {} } else {} return b'),
  wrap('if a {} else {} if b {} else { if b {} else {} } return b'),
  triple,
  wrap('if a {} else {} while b {} return b'),
];

// One pending pair, reused after the preceding join. The largest
// non-declaration top-level if count in the pinned source is eight.
const branchCap=8;
const empty=n=>'if a{}else{}'.repeat(n);
const runOf=n=>wrap(empty(n)+'return b');
const lastArm=body=>wrap(empty(7)+body+' return b');
const nearLimit='art f(a:Int)->Int{return a} art g()->Int{if 0{}else{}if '+
  unary(40)+'{}else{}bind a=1 bind b=2 return ';
const fullImage=nearLimit+'b}return g()';
const tooLarge=nearLimit+'1}return g()';
const seriesCases=[
  ...Array.from({length:branchCap+1},(_,i)=>runOf(i)),
  ...[0,-1].map(a=>'art f(a:Int)->Int{'+
    'if a{bind x=a}else{}if a{}else{bind x=a}'.repeat(4)+'bind x=a return x}return f('+a+')'),
  wrap(empty(3)+'bind t=b if t{bind x=t}else{}'+empty(3)+'if t{}else{bind x=t}bind x=t return x'),
  'art f(a:Int)->Int{'+empty(8)+'return a}art g(a:Int)->Int{'+empty(3)+'return f(a)}return g(-7)',
  'art f(a:Int)->Int{return a}art g(a:Int)->Int{'+empty(6)+'if f(a){}else{}if f(0){}else{bind x=f(a)}return a}return g(4)',
  fullImage,
  runOf(8).padEnd(249),
];
const seriesErrors=[
  lastArm('if a { bind b=2147483648 } else {}'),
  lastArm('if a {} else { bind a=missing }'),
  lastArm('if a { bind x=b bind x=b } else {}'),
  lastArm('if a { bind x=b } else { bind y=x }'),
  lastArm('if a {} else { bind x=-2147483649 }'),
  lastArm('if a {}'),
  wrap(empty(6)+'if a{bind x=b}else{}if x{}else{}return b'),
  wrap(empty(7)+'if a{bind x=b}else{}return x'),
];
const seriesExcluded=[
  ...pairExcluded.filter(s=>s!==triple),
  runOf(9),runOf(10),
  lastArm('if a { if b {} else {} } else {}'),
  lastArm('if a {} else { if b {} else {} }'),
  lastArm('while b {}'),
  tooLarge,
];

const deepLimit=n=>nestedLimit(n).replace('if x {','if x{if x{').replace('else {} return','else{}}else{}return');
const deepData=[deepLimit(15),deepLimit(16)];
// Two then arms (6), pending bind (1), 40 descriptors (120) and
// the innermost formal name (1) consume exactly 128 compiler entries.
const deepCalls=n=>'art f(a:Int)->Int{return a}art g(a:Int)->Int{if a{if a{bind x='+
  'f('.repeat(n)+'a'+')'.repeat(n)+'}else{}}else{}return a}return g(1)';
const deepCases=[
  ...[0,1].flatMap(a=>[0,-1].map(b=>
    'art f(a:Int,b:Int)->Int{bind x=a if x{bind c=b if c{bind d=c}else{bind d=x}bind d=c}'+
    'else{bind c=a if b{bind d=c}else{bind d=b}}bind c=b return c}return f('+a+','+b+')')),
  ...[0,1].map(n=>'art f()->Int{if '+n+'{if 1{bind a=1 bind b=a}else{}}else{if 0{}else{bind a=2 bind b=a}}bind a=-8 return a}return f()'),
  ...[0,1].map(n=>'art f(x:Int)->Int{return x}art g(a:Int)->Int{if a{bind b=a if f(b){bind c=f(b)}else{}}'+
    'else{bind b=a if f(b){}else{bind c=f(b)}}return f(a)}return g('+n+')'),
  wrap('if a{'+empty(7)+'}else{}return b'),
  wrap('if a{}else{'+empty(7)+'}return b'),
  wrap(empty(3)+'if b{if a{}else{}}else{if b{}else{}}'+empty(2)+'return b'),
  wrap('if a{if b{}else{}}else{} if b{}else{if a{}else{}} return b'),
  // Four inputs refused by LIV6 now have checked two-level layouts.
  ...[...blockExcluded,...pairExcluded.slice(3,5)].filter(s=>s.includes('{ if ')),
  deepLimit(9),deepCalls(39),deepCalls(40),
  runOf(8),
  fullImage,
];
const deepErrors=[
  wrap('if a{bind c=b if c{bind c=2147483648}else{}}else{}return b'),
  wrap('if a{}else{if b{}else{bind a=missing}}return b'),
  wrap('if a{if b{bind x=a bind x=b}else{}}else{}return b'),
  wrap('if a{if b{bind c=a}else{bind d=c}}else{}return b'),
  wrap('if a{}else{if b{}else{bind c=a}bind d=c}return b'),
  wrap('if a{bind c=a if b{bind x=c}else{}}else{if c{}else{}}return b'),
  wrap('if a{if b{}else{bind c=-2147483649}}else{}return b'),
  wrap('if a{if b{}}else{}return b'),
  wrap('if a{}else{if a{}else{bind x=b}return b'),
  wrap('if a{if b{bind x=b}else{}}else{}return x'),
  deepLimit(17),deepCalls(41),
];
const deepExcluded=[
  ...seriesExcluded.filter(s=>!deepCases.includes(s)),
  ...['if a{}else{}','while a{}'].flatMap(inner=>[
    wrap('if a{if b{'+inner+'}else{}}else{}return b'),
    wrap('if a{if b{}else{'+inner+'}}else{}return b'),
    wrap('if a{}else{if b{'+inner+'}else{}}return b'),
    wrap('if a{}else{if b{}else{'+inner+'}}return b'),
  ]),
  wrap('if a{'+empty(8)+'}else{}return b'),
  wrap('if a{}else{'+empty(8)+'}return b'),
  wrap('if a{'+empty(4)+'}else{'+empty(4)+'}return b'),
];

// Reconstruct intervals from the ordered control targets. JE lands
// immediately after its matching JMP. Both children must fit their arm.
function checkIntervals(jumps,returns) {
  let index=0;
  for (const [ret] of returns) {
    let count=0;
    function walk(start,end,depth) {
      while (index<jumps.length && jumps[index][0]<end) {
        const [pc,op,alt]=jumps[index++];
        assert(op==='je' && start<=pc && depth<2 && ++count<=branchCap);
        assert(pc+6<=alt-5 && alt<=end);
        walk(pc+6,alt-5,depth+1);
        assert(index<jumps.length);
        const [skip,jump,join]=jumps[index++];
        assert(jump==='jmp' && skip===alt-5 && alt<=join && join<=end);
        walk(alt,join,depth+1);
        start=join;
      }
    }
    walk(11,ret,0);
  }
  assert.equal(index,jumps.length);
}

// Jump destinations are independent source labels. A forward but wrong
// target, a backward edge or an incomplete field must never reach linking.
function checkFixups(bytes,targets) {
  let end=0;
  for (const [pc,op,target] of targets) {
    if (op==='call') continue;
    assert(op==='je' || op==='jmp');
    const field=pc+(op==='je' ? 2 : 1);
    assert(pc>=end && field+4<=target && target<bytes.length);
    assert.equal(bytes.subarray(pc,field).toString('hex'),op==='je' ? '0f84' : 'e9');
    assert.equal(bytes.readInt32LE(field),target-field-4);
    end=field+4;
  }
}
function rejectFixups(plan,series,deep) {
  const {full,loads:{targets}}=plan;
  const jumps=targets.filter(t=>t[1]!=='call');
  if (deep) checkIntervals(jumps,plan.loads.returns);
  else if (series) {
    let index=0;
    for (const [ret] of plan.loads.returns) {
      let count=0;
      while (index<jumps.length && jumps[index][0]<ret) {
        const [skip,join]=jumps.slice(index,index+2);
        assert.equal(skip[1],'je');
        assert.equal(join[1],'jmp');
        assert.equal(skip[2],join[0]+5);
        assert(join[2]<=ret && ++count<=branchCap);
        index+=2;
        if (index<jumps.length) assert(jumps[index][0]>=join[2]);
      }
    }
    assert.equal(index,jumps.length);
  } else assert([4,8].includes(jumps.length));
  let rejected=0;
  for (const [i,[pc,op,target]] of jumps.entries()) {
    const field=pc+(op==='je' ? 2 : 1);
    // Empty arms can share a target. For a single statement substitute
    // the opposite opcode address instead of a valid shared destination.
    const other=deep ? (jumps.find(j=>j[2]!==target)?.[2] ?? jumps[i^1][0])
      : !series ? jumps[i^2][2]
      : jumps.length===2 ? jumps[i^1][0] : jumps[(i+2)%jumps.length][2];
    assert.notEqual(other,target);
    for (const dest of [pc,field+1,target+1,full.length+1,other]) {
      const copy=Buffer.from(full);
      copy.writeInt32LE(dest-field-4,field);
      assert.throws(()=>checkFixups(copy,targets),assert.AssertionError);
      rejected++;
    }
    assert.throws(()=>checkFixups(full.subarray(0,field+3),targets),assert.AssertionError);
    rejected++;
  }
  return rejected;
}
// LIV8 keeps the prior declaration language and the exact optional
// bootstrap limit directive. It does not admit loops or spend ticks.
const headerCases=[
  identity,
  ...[0,1,255,256,2147483646,2147483647].map(n=>'limit '+n+' '+identity),
  'limit 0 '+deepCases[6],'limit 2147483647 '+deepCases[7],
  'limit 1 '+runOf(8),'limit\t000002\r\n'+identity,
  fullImage,('limit 0 '+identity).padEnd(249),'limit 0002147483647 '+deepCases[0],
];
const headerErrors=[
  ...['-1','-0','+1','2147483648','4294967296','1x','0.0','2 3','0 limit 1',''].map(n=>'limit '+n+' '+identity),
  'limit0 '+identity,'limit 1'+identity,'limit','limit 1','limit 1 ',
  'limit 2147483648 '+invalid[1],'limit 0 '+invalid[1],
];
const headerExcluded=['limit 0 '+fullImage,'limit 0 '+wrap('while a{} return b')];

function frame(text,loads,scoped,block,pair,series,deep,header) {
  const data=Buffer.alloc(264);
  data.write(header ? 'LIV8' : deep ? 'LIV7' : series ? 'LIV6' : pair ? 'LIV5' : block ? 'LIV4' : scoped ? 'LIV3' : loads ? 'LIV2' : 'LIV1');
  assert(text.length<=256);
  data.writeUInt32LE(text.length,4);
  data.write(text,8,'ascii');
  return data;
}

function model(dir,text,plan) {
  // Single-pass symbol resolution. A name becomes available only after
  // its body, epilogue and closing brace have been consumed.
  let budget;
  if (plan?.header && text.startsWith('system limit')) {
    const match=/^system[ \t\r\n]+limit[ \t\r\n]+([0-9]+)[ \t\r\n]+/.exec(text);
    assert(match);
    budget=Number(match[1]);
    assert(Number.isInteger(budget) && budget>=0 && budget<=2147483647);
    text='system '+text.slice(match[0].length);
  }
  const bias=budget===undefined ? 0 : 6;
  const tokens=text.match(/[a-z]+|Int|-?\d+|\S/g);
  const table=new Map(), report=Buffer.alloc(816);
  const asm=['.intel_syntax noprefix','.text',...(bias ? ['mov r13d,'+budget] : []),'mov r14d,512','{disp32} jmp .Lroot'];
  let at=0,pc=11+bias,events=0;
  const take=s=>assert.equal(tokens[at++],s);
  function name() {
    const id=tokens[at++];
    assert(/^[a-z]{1,6}$/.test(id));
    assert(!['if','while','return','main','add','sub','mul','lt','eq','band','shr',
      'get','put','abort','read','write'].includes(id));
    return id;
  }
  const refs=[],targets=[],guards=[],returns=[];
  const cleanup=[];
  let params=new Set(),locals=[],peak=8;
  function expr(base) {
    if (/^-?\d+$/.test(tokens[at])) {
      const value=Number(tokens[at++]);
      assert.equal(value|0,value);
      asm.push('mov eax,'+value);
      pc+=5;
      return ()=>value;
    }
    const id=name();
    if (plan && tokens[at]!=='(') {
      if (locals.includes(id)) {
        const slot=locals.indexOf(id);
        assert(base<128 && slot<16);
        const disp=-8*(slot+1);
        refs.push([pc,disp]);
        asm.push('mov eax,DWORD PTR [rbp'+disp+']');
        pc+=3;
        const index=params.size+slot;
        return values=>values[index];
      }
      assert(params.has(id) && base<128);
      const index=[...params].indexOf(id);
      const disp=8*(params.size-index+1);
      assert([16,24,32,40].includes(disp));
      refs.push([pc,disp]);
      asm.push('mov eax,DWORD PTR [rbp+'+disp+']');
      pc+=3;
      return values=>values[index];
    }
    assert(table.has(id));
    const {arity,offset,body}=table.get(id);
    const args=[];
    const sp=base+3;
    assert(sp<=128);
    take('(');
    for (let i=0;i<arity;i++) {
      if (i) take(',');
      args.push(expr(sp));
      assert(events<48);
      const pos=48+16*events++;
      report.set([sp,arity-i,0,tokens[at].charCodeAt(0)],pos);
      report.writeUInt32LE(offset,pos+8);
      report.writeUInt32LE(pc,pos+12);
      asm.push('push rax');
      pc++;
    }
    take(')');
    guards.push(pc+10);
    targets.push([pc+14,'call',offset]);
    asm.push('dec r14d','jns 1f','mov ecx,5','call [r15+32]','1: call .Lfn'+id,'inc r14d');
    pc+=22;
    return (values,used,depth)=>{
      const actual=[];
      for (const arg of args) actual.push(arg(values,used+8*actual.length,depth));
      assert(depth<2);
      const frame=used+8*arity+(arity ? 16 : 8);
      peak=Math.max(peak,frame);
      return body(actual,frame,depth+1);
    };
  }
  take('system');
  while (tokens[at]==='art') {
    take('art');
    const id=name(),offset=pc;
    assert(table.size<2 && !table.has(id));
    params=new Set();
    take('(');
    while (tokens[at]!==')') {
      if (params.size) take(',');
      const arg=name();
      assert(!params.has(arg) && params.size<4);
      params.add(arg);
      take(':'); take('Int');
    }
    const arity=params.size;
    for (const s of [')','-','>','Int','{']) take(s);
    asm.push('.Lfn'+id+':');
    if (arity) { asm.push('push rbp','mov rbp,rsp'); pc+=4; }
    function bindings(base) {
      const init=[];
      while (plan?.scoped && tokens[at]==='bind') {
        take('bind');
        const local=name();
        assert(locals.length<16 && !params.has(local) && !locals.includes(local));
        take('=');
        // The pending name occupies one compiler slot but is not visible.
        init.push(expr(base+1));
        if (!arity && !locals.length) { asm.push('push rbp','mov rbp,rsp'); pc+=4; }
        asm.push('push rax');
        pc++;
        locals.push(local);
      }
      return (values,used,depth)=>{
        for (const evaluate of init) {
          const v=evaluate(values,used,depth);
          if (!arity && !values.length) used+=8;
          values.push(v);
          used+=8;
          peak=Math.max(peak,used);
        }
        return used;
      };
    }
    function leave(floor) {
      const saved=locals.length;
      while (locals.length>floor) {
        locals.pop();
        cleanup.push([pc++,'pop rcx']);
        asm.push('pop rcx');
      }
      if (saved && !floor && !arity) { cleanup.push([pc++,'pop rbp']); asm.push('pop rbp'); }
    }
    let branches=0;
    function sequence(base,depth) {
      const steps=[bindings(base)];
      while (plan?.block && tokens[at]==='if') {
        assert(depth<(plan.deep ? 2 : 1));
        assert(++branches<=(plan.series ? branchCap : plan.pair ? 2 : 1));
        const label=id+'_'+branches;
        take('if');
        const condition=expr(base+2);
        const floor=locals.length;
        const arm=shift=>{
          take('{');
          const run=sequence(base+shift,depth+1);
          leave(floor);
          take('}');
          return run;
        };
        asm.push('test eax,eax','{disp32} je .Lelse_'+label);
        const skip=[pc+2,'je'];
        targets.push(skip);
        pc+=8;
        const yes=arm(3);
        asm.push('{disp32} jmp .Lend_'+label,'.Lelse_'+label+':');
        const join=[pc,'jmp'];
        targets.push(join);
        pc+=5;
        skip.push(pc);
        take('else');
        const no=arm(1);
        asm.push('.Lend_'+label+':');
        join.push(pc);
        steps.push((values,used,depth)=>{
          const selected=condition(values,used,depth) ? yes : no;
          selected(values.slice(),used,depth);
          return used;
        },bindings(base));
      }
      return (values,used,callDepth)=>{
        for (const step of steps) used=step(values,used,callDepth);
        return used;
      };
    }
    const statements=sequence(0,0);
    take('return');
    const result=expr(0);
    const body=(values,used,depth)=>{
      used=statements(values,used,depth);
      return result(values,used,depth);
    };
    leave(0);
    params=new Set();
    returns.push([pc+(arity?1:0),arity]);
    if (arity) { asm.push('pop rbp','ret '+8*arity); pc+=4; }
    else { asm.push('ret'); pc++; }
    take('}');
    const token=[...id].reduce((n,c)=>32*n+c.charCodeAt(0)-96,0)+256;
    const index=4*table.size;
    report.writeUInt32LE(token,index);
    report.writeUInt32LE(offset,index+8);
    report.writeUInt32LE(arity,index+16);
    table.set(id,{arity,offset,body});
  }
  assert(table.size);
  take('return');
  asm.push('.Lroot:');
  const root=pc;
  const evaluate=expr(0);
  asm.push('ret');
  pc++;
  assert.equal(at,tokens.length);
  assert(pc<=1024);
  report.writeUInt32LE(table.size,24);
  report.writeUInt32LE(4,28);
  report.writeUInt32LE(pc,40);
  report.writeUInt32LE(events,44);
  const run=(cmd,args,input)=>execFileSync(cmd,args,{cwd:dir,env,input,timeout:2000});
  run('as',['--64','-o','ref.o'],asm.join('\n')+'\n');
  assert.match(run('readelf',['-r','ref.o']).toString(),/no relocations/);
  run('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
  const bytes=fs.readFileSync(join(dir,'ref.bin'));
  assert.equal(bytes.length,pc);
  assert.equal(bytes.readInt32LE(7+bias)+11+bias,root);
  if (plan) {
    const output=Buffer.alloc(4);
    output.writeInt32LE(evaluate([],8,0));
    assert(refs.length);
    if (plan.pair) checkFixups(bytes,targets);
    if (plan.dataOnly) assert(peak>96); else assert(peak<=96);
    Object.assign(plan,{full:bytes,output,depth:0,site:0,status:0,tree:true,wide:true,
      loads:{budget,refs,cleanup,targets,guards,returns,root,peak}});
  }
  return Buffer.concat([report,bytes]);
}

module.exports=function fixtures(compile,source,execute,scoped=false,block=false,profile=null) {
  const header=profile==='header',deep=header || profile==='deep',series=deep || profile==='series',pair=series || profile==='pair';
  const loads=!!execute;
  const plans=[];
  const positive=header ? headerCases : deep ? deepCases.concat(deepData) : series ? seriesCases : pair ? pairCases : block ? blockCases.concat(blockData) : scoped ? scopedCases.concat(scopedData) : loads ? reads : good;
  const negative=scoped ? invalid.concat(badReads,scopedErrors,block ? blockErrors : [],pair ? pairErrors : [],series ? seriesErrors : [],deep ? deepErrors : [],header ? headerErrors : []) : loads ? invalid.concat(badReads) : invalid;
  const outside=loads ? excluded.filter(s=>s!==identity).concat(header ? headerExcluded.concat(deepExcluded) : deep ? deepExcluded : series ? seriesExcluded : pair ? pairExcluded : block ? blockExcluded : []) : excluded;
  const rows=[],allowed=new Set();
  const dir=fs.mkdtempSync('/tmp/runelle-live-');
  const reject=input=>rows.push({input,bytes:Buffer.alloc(0),status:2});
  // This hosted-only diagnostic records the token and depth at abort.
  const diagnostic=compile(Buffer.from(source.toString().replaceAll('return abort(2)',
    'return abort(add(add(1,get(1)),mul(1024,add(1,get(7)))))')));
  assert.equal(diagnostic.status,0);
  const diagnose=decode(diagnostic.bytes,true);
  try {
    for (const spec of positive) {
      const text='system '+spec;
      const plan=loads ? {scoped,block,pair,series,deep,header,dataOnly:deep ? deepData.includes(spec) : block ? blockData.includes(spec) : scoped && scopedData.includes(spec)} : null;
      const bytes=model(dir,text,plan);
      if (deep && spec===deepCalls(40)) assert.equal(bytes[48],127);
      if (series && spec===fullImage) assert.equal(plan.full.length,1024);
      if (loads && !plan.dataOnly) plans.push(plan);
      assert.deepEqual(compile(Buffer.from(text)),{status:0,bytes:bytes.subarray(816)},text);
      rows.push({input:frame(text,loads,scoped,block,pair,series,deep,header),bytes,status:0});
      allowed.add(bytes.toString('hex'));
    }
    for (const spec of [...negative,...outside]) {
      const text='system '+spec;
      const r=compile(Buffer.from(text));
      assert.equal(r.status,negative.includes(spec)?2:0,text);
      if (r.status) assert.equal(r.bytes.length,0);
      if (header && spec===headerExcluded[0]) assert.equal(r.bytes.length,1030);
      if (series && spec===tooLarge) assert.equal(r.bytes.length,1026);
      assert.throws(()=>model(dir,text,loads ? {scoped,block,pair,series,deep,header} : null),assert.AssertionError,text);
      reject(frame(text,loads,scoped,block,pair,series,deep,header));
    }
    if (header) {
      // Every header error precedes any declaration work. The last control
      // has a valid zero header and instead reaches a failing argument.
      const tokens=[45,45,43,0,0,0,0,0,12891700,1876,12891700,0,12891700,0,-1,0,41];
      assert.equal(tokens.length,headerErrors.length);
      tokens.forEach((token,i)=>{
        const input=Buffer.from('system '+headerErrors[i]);
        const sp=i===tokens.length-1 ? 1 : 0;
        assert.deepEqual(diagnose(input),{status:token+1+1024*(sp+1),bytes:Buffer.alloc(0)},headerErrors[i]);
      });
    }
    if (deep) {
      const faults=[[259,7],[257,3],[280,7],[125,6],[125,3],[123,4],[0,5],
        [125,4],[609900366,1],[125,1],[282,6],[257,128]];
      assert.equal(faults.length,deepErrors.length);
      for (const [i,[token,sp]] of faults.entries()) {
        const input=Buffer.from('system '+deepErrors[i]);
        assert.deepEqual(diagnose(input),{status:token+1+1024*(sp+1),bytes:Buffer.alloc(0)},deepErrors[i]);
      }
    }
    if (series) {
      const faults=[[258,4],[257,2],[280,4],[125,3],[0,2],[609900366,1],[123,3],[125,1]];
      assert.equal(faults.length,seriesErrors.length);
      for (const [i,[token,sp]] of faults.entries()) {
        const input=Buffer.from('system '+seriesErrors[i]);
        assert.deepEqual(diagnose(input),{status:token+1+1024*(sp+1),bytes:Buffer.alloc(0)},seriesErrors[i]);
      }
    }
    if (pair) {
      const faults=[[123,3],[125,5],[259,2],[259,4],[125,1],[609900366,4],
        [0,4],[0,2],[609900366,1],[609900366,1],[282,3]];
      assert.equal(faults.length,pairErrors.length);
      for (const [i,[token,sp]] of faults.entries()) {
        const input=Buffer.from('system '+pairErrors[i]);
        assert.deepEqual(diagnose(input),{status:token+1+1024*(sp+1),bytes:Buffer.alloc(0)},pairErrors[i]);
      }
    }
    if (block) {
      // Token and stack depth at the pinned bad() site, including the
      // pending name when a collision precedes a malformed initializer.
      const faults=[[258,4],[257,2],[259,4],[125,3],[125,1],[609900366,2],
        [125,5],[609900366,4],[0,4],[0,2],[609900366,1],[176997,3],[609900366,3],[282,3]];
      assert.equal(faults.length,blockErrors.length);
      for (const [i,[token,sp]] of faults.entries()) {
        const input=Buffer.from('system '+blockErrors[i]);
        assert.deepEqual(diagnose(input),{status:token+1+1024*(sp+1),bytes:Buffer.alloc(0)},blockErrors[i]);
      }
    }
    if (scoped) for (const [i,token,sp] of [[0,609900366,2],[1,75460,2],[2,280,1],[3,280,1],
      [4,-1,1],[5,125,1],[6,609900366,2],[7,0,1],[8,0,1],[11,41,4],[12,273,0]]) {
      const input=Buffer.from('system '+scopedErrors[i]);
      assert.deepEqual(diagnose(input),{status:token+1+1024*(sp+1),bytes:Buffer.alloc(0)},scopedErrors[i]);
    }
    if (loads) for (const [i,token,sp] of [[0,125,1],[1,-1,1],[2,125,1],[3,41,4],[6,44,4]]) {
      const input=Buffer.from('system '+badReads[i]);
      assert.deepEqual(diagnose(input),{status:token+1+1024*(sp+1),bytes:Buffer.alloc(0)},badReads[i]);
    }
    for (const [i,token,sp] of [[0,262,0],[1,41,1],[2,41,1],[3,41,3],[4,0,3],[5,41,3],[11,0,128]]) {
      const input=Buffer.from('system '+invalid[i]);
      assert.deepEqual(diagnose(input),{status:token+1+1024*(sp+1),bytes:Buffer.alloc(0)},invalid[i]);
    }
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
  const sample=rows[7].input;
  for (const n of [0,4,7,8,263]) reject(sample.subarray(0,n));
  reject(Buffer.concat([sample,Buffer.of(0)]));
  for (const [i,v] of [[0,0],[0,0x32474953],[4,0],[4,257],[4,-1],[260,1]]) {
    const copy=Buffer.from(sample);
    copy.writeInt32LE(v,i);
    reject(copy);
  }
  const validate=(b,_,index)=>{
    assert(allowed.has(b.toString('hex')));
    // A single changed literal may match a different positive fixture.
    if (pair) assert(b.equals(rows[index].bytes));
  };
  const record=rows[7].bytes;
  for (let i=0;i<record.length;i++) {
    const damaged=Buffer.from(record);
    damaged[i]^=1;
    assert.throws(()=>validate(damaged,null,7),assert.AssertionError);
  }
  if (loads) {
    const digest=require('node:crypto').createHash('sha256');
    plans.forEach(p=>digest.update(p.full.toString('hex')+'\n'));
    if (header) assert.equal(digest.digest('hex'),'08135499c24bee12808e6c27c6f88659d2e78abe66cf7826fad484a0e69a31f1');
    else if (deep) assert.equal(digest.digest('hex'),'91f14a4e7c3d8d2ce68bf2ba4355f8eca3f8b351dfe098b19592bf4796b5d6a3');
    else if (series) assert.equal(digest.digest('hex'),'5ca8ec4c3afa38f296fa6aa6c047b25fd9e79f0d38cdab2fa19390789d9a7d26');
    else if (pair) assert.equal(digest.digest('hex'),'dc78b0620431089465ba80175beb6fd4644d65e0181bb331c2e4e4a2ac4d84c0');
    else if (block) assert.equal(digest.digest('hex'),'52432eb2c02a8d1099b36185dc64d2e21d46aa1cff19d7a63d2fc87f4482c98e');
    else if (scoped) assert.equal(digest.digest('hex'),'55a4b02ef9cd2296a998d41b3eddb599c35eb552c758eccd633c1239962e7eef');
    else assert.equal(digest.digest('hex'),'03586324f8660b51a82dddbbc0a3ef2512be94a1b1fa61370e7d96972359b67d');
    const wrongVersion=Buffer.from(sample);
    wrongVersion.write('LIV1');
    reject(wrongVersion);
    if (header) { const old=Buffer.from(sample); old.write('LIV7'); reject(old); }
    if (deep) { const old=Buffer.from(sample); old.write('LIV6'); reject(old); }
    if (series) { const old=Buffer.from(sample); old.write('LIV5'); reject(old); }
    if (pair) { const old=Buffer.from(sample); old.write('LIV4'); reject(old); }
    if (block) { const old=Buffer.from(sample); old.write('LIV3'); reject(old); }
    if (scoped) { const old=Buffer.from(sample); old.write('LIV2'); reject(old); }
  }
  if (pair) console.log(plans.reduce((sum,p)=>sum+rejectFixups(p,series,deep),0),'invalid fixups rejected as data');
  const failures=rows.length-positive.length;
  rows.push(...rows.slice(0,positive.length));
  console.log(positive.length,header ? 'header images, 85 hosted first faults,' : deep ? 'deep images, 68 hosted first faults,' : series ? 'series images, 56 hosted first faults,' : pair ? 'sequential images, 48 hosted first faults,' : block ? 'branch images, 37 hosted first faults,' : scoped ? 'local images, 23 hosted first faults,' : loads ? 'formal load images, 12 hosted first faults,' : 'live declaration images, 7 hosted first faults,',record.length,'data mutations');
  function witness(i,record) {
    if (i>=plans.length) return;
    assert.deepEqual(record,rows[i].bytes);
    execute(plans[i],record,b=>b.subarray(816));
    if (i===plans.length-1) console.log(header ? 'Verified header returns:' : deep ? 'Verified deep returns:' : series ? 'Verified series returns:' : pair ? 'Verified sequential returns:' : block ? 'Verified live branch returns:' : scoped ? 'Verified live local returns:' : 'Verified live parameter returns:',plans.length);
  }
  return {rows,validate,successes:2*positive.length,failures,witness};
};
