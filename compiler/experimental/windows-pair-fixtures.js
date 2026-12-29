'use strict';
const assert=require('node:assert/strict');
const {run}=require('../../runelle/pure');
// The source, reference assembly, and independent BigInt oracle are fixed
// fixture data. No arbitrary executable or caller-provided byte input.
const MIN=-2147483648n,MAX=2147483647n,O=2147483648n,D=2147483649n,L=2147483650n;
const arithmeticPairs=[
 [0,0],[1,2],[-1,1],[2,-7],[-7,2],[-7,-2],[2147483647,1],[1,2147483647],
 [-2147483648,-1],[-2147483648,1],[-2147483648,0],[0,-2147483648],
 [2147483647,2147483647],[-2147483648,-2147483648],[65536,65536],[-65536,65536],
 [46340,46340],[-46341,46341],[0,-1]
];
const sumPairs=[
 [0,-2147483648],[0,2147483647],[1,2147483647],[2,2147483647],[2,2147483646],
 [3,-7],[3330,-2147483648],[3331,2147483647-3331*3330/2],
 [3331,2147483647-3331*3330/2+1],[3331,0],[3332,0],[3332,-2147483648],
 [3332,2147483647],[10000,0],[10000,2147483647],[10001,2147483647],[-1,0],[-2147483648,1],[2147483647,0]
];
const lazyPairs=[...arithmeticPairs,[-2147483648,-2],[-1,-2147483648],[2147483647,0],[0,2147483647],[-2147483648,2147483647],[2147483647,-2147483648],[1,0],[-1,0]];
const swap=xs=>xs.map(([a,b])=>[b,a]);
const p=(i)=>i===0?'a':'b', reg=i=>i===0?'ecx':'edx';
const f=(tree)=>'program fn f(a:Int,b:Int)->Int{return '+tree+'} return f(0,0)';
function direct(name,op,left,right){
  return{name,kind:'direct',op,left,right,source:f(op+'('+p(left)+','+p(right)+')'),pairs:arithmeticPairs};
}
function power(name,left,divisor){
  return{name,kind:'power2',left,divisor,source:f('div('+p(left)+','+divisor+')'),pairs:arithmeticPairs};
}
function sum(name,count,seed,step){
  return{name,kind:'sum',count,seed,source:'program fn s(x:Int,i:Int)->Int{return '+step+'} fn f(a:Int,b:Int)->Int{return repeat('+p(count)+','+p(seed)+',s)} return f(0,0)',pairs:count===0?sumPairs:swap(sumPairs)};
}
const baseFixtures=[
 direct('add','add',0,1),direct('sub-swapped','sub',1,0),direct('mul-repeat','mul',0,0),
 direct('mul','mul',0,1),direct('div','div',0,1),direct('div-swapped','div',1,0),
 power('pow1',0,1),power('pow2',1,2),power('pow16',0,16),power('pow128',1,128),
 power('pow256',0,256),power('pow65536',1,65536),power('pow1073741824',0,1073741824),
 sum('sum',0,1,'add(x,i)'),sum('sum-swapped',1,0,'add(i,x)')
];
// Metadata for the new trusted source/assembly/oracle fixtures is
// authored independently of the emitter's verified IR.
const arm=(op,left,right)=>({op,args:[left,right]});
const textArm=v=>typeof v==='object'?v.op+'('+v.args.join(',')+')':String(v);
function adjustment(name,v){
  return{name,kind:'result',value:v,source:f(textArm(v)),pairs:arithmeticPairs};
}
function conditional(name,cmp,left,right,yes,no){
  return{name,kind:'conditional',cmp,test:[left,right],yes,no,
    source:f('if '+cmp+'('+left+','+right+') { '+textArm(yes)+' } else { '+textArm(no)+' }'),pairs:lazyPairs};
}
const extraFixtures=[
 adjustment('identity','a'),
 adjustment('adjust-add',arm('add','a',1)),
 adjustment('adjust-left-sub',arm('sub',-2147483648,'a')),
 adjustment('adjust-mul',arm('mul','b',-2)),
 conditional('lazy-lt-div-add','lt','a',0,arm('div','a','b'),arm('add','a','b')),
 conditional('lazy-eq-zero','eq','a',0,0,arm('div','b','a')),
 conditional('lazy-min','lt','a','b','a','b'),
 conditional('lazy-adjust','lt','a','b',arm('add','a',2147483647),arm('sub','b',2147483647)),
 conditional('lazy-power2','lt','a',-1,arm('div','a',2),arm('mul','b',-2)),
 conditional('lazy-two-div','lt','a','b',arm('div','a','b'),arm('div','b','a'))
];
// Count/fuel boundaries and potential early/later signed overflow. Each
// fixture uses the same finite trusted corpus; swapped entry formals
// receive the same counts/seeds in opposite order.
const compoundPairs=[
 [0,-2147483648],[0,2147483647],[1,2147483647],[1,-2147483648],
 [2,2147483647],[2,-2147483648],[2,2147483646],[2,-2147483647],
 [3,0],[5,-3],[5,3],[1426,0],[1427,0],[1428,0],[10000,0],[10001,0],
 [-1,0],[-2147483648,2147483647],[2147483647,-2147483648],
 [1427,2147483647-1426],[1428,2147483647-1426],[1428,2147483647-1425],
 [1427,-2147483648+1426],[1428,-2147483648+1426],[1428,-2147483648+1425],
 [10000,2147483647],[10000,-2147483648],[10001,2147483647],[10001,-2147483648],
 [1,1073741824],[1,-1073741825]
];
function compound(name,count,seed,cmp,left,right,yes,no){
  const body='if '+cmp+'('+left+','+right+') { '+textArm(yes)+' } else { '+textArm(no)+' }';
  return{name,kind:'compound',count,seed,cmp,test:[left,right],yes,no,
    source:'program fn s(x:Int,i:Int)->Int{return '+body+'} fn f(a:Int,b:Int)->Int{return repeat('+p(count)+','+p(seed)+',s)} return f(0,0)',
    pairs:count===0?compoundPairs:swap(compoundPairs)};
}
const compoundFixtures=[
 compound('repeat-alternate',0,1,'lt','x','i',arm('add','x',1),arm('sub','x',1)),
 compound('repeat-later-high',0,1,'eq','i',0,arm('add','x',0),arm('add','x',1)),
 compound('repeat-later-low',0,1,'eq','i',0,arm('sub','x',0),arm('sub','x',1)),
 compound('repeat-mul-swapped',1,0,'lt','i',1,arm('mul','x',2),arm('sub','x','i')),
 compound('repeat-mixed-threshold',0,1,'lt',-1,'x',arm('add','x','i'),arm('sub','x',1))
];
// Independent fixture-side adjustment recognizer. Metadata is authored
// separately from typed emitter IR. Both selected arms must represent
// an addition to the same accumulator, without an extra checked negation.
function addend(v){
  if(v.op==='add'){
    if(v.args[0]==='x')return v.args[1];
    if(v.args[1]==='x')return v.args[0];
  }
  if(v.op==='sub'&&v.args[0]==='x'&&typeof v.args[1]==='number'&&v.args[1]!==-2147483648)
    return -v.args[1];
  return null;
}
function adjustmentEligible(f){return f.kind==='compound'&&addend(f.yes)!==null&&addend(f.no)!==null;}
const adjustmentFixtures=[
 compound('repeat-commuted-adjust',0,1,'lt','i',1,arm('add','i','x'),arm('sub','x',-2)),
 compound('repeat-double-adjust',0,1,'eq','i',0,arm('add','x','x'),arm('sub','x',-1)),
 compound('repeat-min-literal-fallback',0,1,'eq','i',0,arm('sub','x',-2147483648),arm('add','x',1)),
 compound('repeat-variable-sub-fallback',0,1,'lt','x','i',arm('sub','x','i'),arm('add','x',1)),
 compound('repeat-other-base-fallback',0,1,'eq','i',0,arm('add','i',1),arm('add','x',1)),
 compound('repeat-left-sub-fallback',0,1,'eq','i',0,arm('sub',1,'x'),arm('add','x',1))
];
// Extra selected overflow/Limit witnesses; prior fixture corpora remain
// byte-for-byte unchanged and continue their existing coverage.
for(const f of adjustmentFixtures)f.pairs=[...f.pairs,[1,-1],[2,-1],[1,0],[2,0]];
// Author reference eligibility explicitly, independently of the IR matcher.
const rangeFixtures=[
 compound('range-swapped',1,0,'lt','x',17,arm('sub','x',3),arm('add','i','x')),
 compound('range-constants',0,1,'lt',-23,'x',arm('add',1504893,'x'),arm('add','x',-1504893)),
 compound('range-zero',0,1,'lt',0,'x',arm('add','x',0),arm('sub','x',0)),
 compound('cross-low',0,1,'lt',-1,'x',arm('add','x','i'),arm('add','x',1)),
 compound('cross-high',0,1,'lt',-1,'x',arm('sub','x',1),arm('sub','x',2)),
 compound('unsafe-product',0,1,'lt',0,'x',arm('add','x',1504894),arm('sub','x',1)),
 compound('unsafe-negative',0,1,'lt',0,'x',arm('add','x','i'),arm('sub','x',1504894)),
 compound('unsafe-double',0,1,'lt',0,'x',arm('add','x','x'),arm('sub','x',1)),
 compound('unsafe-equal',0,1,'eq',0,'x',arm('add','x','i'),arm('sub','x',1)),
 compound('unsafe-min',0,1,'lt',0,'x',arm('add','x','i'),arm('sub','x',-2147483648)),
 compound('unsafe-index',0,1,'lt',-1,'x',arm('sub','x','i'),arm('sub','x',1))
];
const reduced=new Set(['repeat-mixed-threshold','range-swapped','range-constants','range-zero']);
for(const f of rangeFixtures){
  const more=[16,17,18,-24,-23,-22,0,-1,1].flatMap(x=>[0,1,2,1427,1428].map(n=>[n,x]));
  f.pairs=f.pairs.concat(f.count===0?more:swap(more));
}
const fixtures=[...baseFixtures,...extraFixtures,...compoundFixtures,...adjustmentFixtures,...rangeFixtures];
function expected(f,values){
  const v=values.map(BigInt),checked=x=>x<MIN||x>MAX?O:x;
  const atom=n=>n==='a'?v[0]:n==='b'?v[1]:BigInt(n);
  function evaluate(n){
    if(typeof n!=='object')return atom(n);
    const [x,y]=n.args.map(atom);
    if(n.op==='add')return checked(x+y);
    if(n.op==='sub')return checked(x-y);
    if(n.op==='mul')return checked(x*y);
    if(y===0n)return D;if(x===MIN&&y===-1n)return O;return x/y;
  }
  if(f.kind==='compound'){
    const n=v[f.count];if(n<0n||n>10000n)return L;
    let x=v[f.seed];
    for(let i=0n;i<n;i++){
      // This independent step oracle does not use emitted register
      // allocation or the folded step threshold: it counts each
      // selected step's seven source nodes in execution order.
      if(6n+(i+1n)*7n>10000n)return L;
      const term=t=>t==='x'?x:t==='i'?i:BigInt(t);
      const [a,b]=f.test.map(term);
      const selected=(f.cmp==='lt'?a<b:a===b)?f.yes:f.no;
      const [l,r]=selected.args.map(term);
      let next;
      if(selected.op==='add')next=l+r;
      else if(selected.op==='sub')next=l-r;
      else next=l*r;
      if(next<MIN||next>MAX)return O;
      x=next;
    }
    return x;
  }
  if(f.kind==='result')return evaluate(f.value);
  if(f.kind==='conditional'){
    const [a,b]=f.test.map(atom);
    return evaluate((f.cmp==='lt'?a<b:a===b)?f.yes:f.no);
  }
  if(f.kind==='sum'){
    const n=v[f.count];if(n<0n||n>10000n)return L;
    let x=v[f.seed];
    for(let i=0n;i<n;i++){
      if(6n+(i+1n)*3n>10000n)return L;
      x+=i;if(x<MIN||x>MAX)return O;
    }
    return x;
  }
  const x=v[f.left];
  if(f.kind==='power2')return x/BigInt(f.divisor);
  const y=v[f.right];
  if(f.op==='add')return checked(x+y);
  if(f.op==='sub')return checked(x-y);
  if(f.op==='mul')return checked(x*y);
  if(y===0n)return D;if(x===MIN&&y===-1n)return O;return x/y;
}
function interpreted(f,a,b){
  assert.match(f.source,/return f\(0,0\)$/);
  const src=f.source.replace(/return f\(0,0\)$/,'return f('+a+','+b+')');
  try{return BigInt(run(src));}
  catch(e){const fault={Overflow:O,Division:D,Limit:L}[e.detail?.code];if(fault===undefined)throw e;return fault;}
}
// Independently assembled reference, expressed as MASM instructions, not
// a copy of emitter bytes. Its shape is selected by explicit trusted
// fixture metadata, never by the compiler's IR or its code.
function reference(f){
  const head=['OPTION CASEMAP:NONE','PUBLIC pairref','PUBLIC pairref_end','.code','pairref PROC'];
  const tail=['pairref ENDP','pairref_end LABEL BYTE','END'];
  let body=[];
  const load=(v,right)=>'mov '+(right?'r8d':'eax')+','+(v==='a'?'ecx':v==='b'?'edx':String(v));
  function asmArm(v,prefix){
    if(typeof v!=='object')return[load(v,false),'cdqe','ret'];
    const [a,b]=v.args,op=v.op,out=[load(a,false)];
    if(op==='div'&&typeof b==='number'){
      if(b!==1)out.push('test eax,eax','lea edx,[rax+'+(b-1)+']','cmovs eax,edx','sar eax,'+Math.log2(b));
      out.push('cdqe','ret');return out;
    }
    out.push(load(b,true));
    const o=prefix+'overflow',d=prefix+'division',q=prefix+'divide';
    if(op==='div'){
      out.push('test r8d,r8d','je short '+d,'cmp r8d,-1','jne short '+q,'cmp eax,80000000h','je short '+o,q+':','cdq','idiv r8d');
    }else out.push(({add:'add',sub:'sub',mul:'imul'}[op])+' eax,r8d','jo short '+o);
    out.push('cdqe','ret',o+':','mov eax,80000000h','ret');
    if(op==='div')out.push(d+':','mov eax,80000001h','ret');
    return out;
  }
  if(f.kind==='compound'){
    const loadStep=(v,right)=>'mov '+(right?'ecx':'eax')+','+(v==='x'?'r9d':v==='i'?'r10d':String(v));
    function stepArm(v){
      return [loadStep(v.args[0],false),loadStep(v.args[1],true),
        ({add:'add',sub:'sub',mul:'imul'}[v.op])+' eax,ecx','jo short overflow'];
    }
    body=['mov r8d,'+reg(f.count),'mov r9d,'+reg(f.seed),'cmp r8d,10000','ja short limit',
      'xor r10d,r10d','loop_again:','cmp r10d,r8d','je short done','cmp r10d,1427','je short limit',
      loadStep(f.test[0],false),loadStep(f.test[1],true),'cmp eax,ecx',(f.cmp==='lt'?'jge':'jne')+' short other_step'];
    if(reduced.has(f.name)){
      const total=d=>d==='i'?['lea eax,[r8-1]','imul eax,r8d','shr eax,1']:
        ['mov eax,'+d,'imul eax,r8d'];
      body.splice(2,0,'cmp r8d,1427','ja short replay_step',
        loadStep(f.test[0],false),loadStep(f.test[1],true),'cmp eax,ecx','jge short alternate_delta',
        ...total(addend(f.yes)),'jmp short apply_delta','alternate_delta:',...total(addend(f.no)),
        'apply_delta:','add eax,r9d','jo short replay_step','cdqe','ret','replay_step:');
    }
    if(adjustmentEligible(f)){
      body.push(loadStep(addend(f.yes),true),'jmp short commit_step','other_step:',
        loadStep(addend(f.no),true),'commit_step:','add r9d,ecx','jo short overflow');
    }else body.push(...stepArm(f.yes),'jmp short commit_step','other_step:',...stepArm(f.no),'commit_step:','mov r9d,eax');
    body.push('inc r10d','jmp short loop_again','done:','movsxd rax,r9d','ret',
      'overflow:','mov eax,80000000h','ret','limit:','mov eax,80000002h','ret');
  }else if(f.kind==='result')body=asmArm(f.value,'result_');
  else if(f.kind==='conditional'){
    body=[load(f.test[0],false),load(f.test[1],true),'cmp eax,r8d',
      (f.cmp==='lt'?'jge':'jne')+' short other',
      ...asmArm(f.yes,'yes_'),'other:',...asmArm(f.no,'no_')];
  }else if(f.kind==='sum'){
    body=[
      'mov r8d,'+reg(f.count),'mov r9d,'+reg(f.seed),'cmp r8d,3331','ja short slow',
      'lea eax,[r8-1]','imul eax,r8d','shr eax,1','add eax,r9d','jo short slow','cdqe','ret',
      'slow:','cmp r8d,10000','ja short limit','mov eax,r9d','xor ecx,ecx',
      'again:','cmp ecx,3331','je short limit','add eax,ecx','jo short overflow','inc ecx','cmp ecx,r8d','jb short again','cdqe','ret',
      'overflow:','mov eax,80000000h','ret','limit:','mov eax,80000002h','ret'
    ];
  }else if(f.kind==='power2'){
    body=['mov eax,'+reg(f.left)];
    if(f.divisor!==1){
      body.push('test eax,eax','lea edx,[rax+'+(f.divisor-1)+']','cmovs eax,edx','sar eax,'+Math.log2(f.divisor));
    }
    body.push('cdqe','ret');
  }else{
    body=['mov eax,'+reg(f.left),'mov r8d,'+reg(f.right)];
    if(f.op==='div'){
      body.push('test r8d,r8d','je short division','cmp r8d,-1','jne short divide','cmp eax,80000000h','je short overflow','divide:','cdq','idiv r8d');
    }else body.push(({add:'add',sub:'sub',mul:'imul'}[f.op])+' eax,r8d','jo short overflow');
    body.push('cdqe','ret','overflow:','mov eax,80000000h','ret');
    if(f.op==='div')body.push('division:','mov eax,80000001h','ret');
  }
  return [...head,...body,...tail].join('\n')+'\n';
}
function literal(n){return '0'+BigInt.asUintN(64,n).toString(16)+'h';}
const regs=['rbx','rbp','rsi','rdi','r12','r13','r14','r15'];
const sent=i=>0x1122334455667788n+BigInt(i)*0x0101010101010101n;
function caller(pairs){
  // Deliberately dirty upper argument halves, then repeat with clean
  // zero-high halves. ABI only defines low Int32 for these arguments.
  const inputs=pairs.flatMap(([a,b])=>[[a,b,0], [a,b,1]]);
  const qa=(n,d)=>BigInt.asUintN(32,BigInt(n))|(d?0xa5a53c69n<<32n:0n);
  const qb=(n,d)=>BigInt.asUintN(32,BigInt(n))|(d?0x5a5ac396n<<32n:0n);
  const lines=['OPTION CASEMAP:NONE','EXTERN pairi32:PROC','EXTERN pairref:PROC',
    'EXTERN GetStdHandle:PROC','EXTERN WriteFile:PROC','EXTERN ExitProcess:PROC','PUBLIC start','.const','ALIGN 16'];
  for(let i=6;i<=15;i++)lines.push('v'+i+' QWORD '+literal(sent(i))+','+literal(~sent(i)));
  lines.push('pairs LABEL QWORD');
  for(const [a,b,d]of inputs)lines.push('QWORD '+literal(qa(a,d))+','+literal(qb(b,d)));
  lines.push('.data','savedStack QWORD 0','results QWORD '+inputs.length+' DUP(0)','.code');
  // This trusted caller owns the ABI shadow space. It never relies on
  // a nonvolatile register for loop state, so each can be independently
  // overwritten with and checked against its distinct full-width canary.
  lines.push('probe MACRO target');
  for(const [i,r]of regs.entries())lines.push('mov '+r+','+literal(sent(i)));
  for(let i=6;i<=15;i++)lines.push('movdqu xmm'+i+',XMMWORD PTR [v'+i+']');
  for(let i=0;i<4;i++){lines.push('mov r10,'+literal(sent(20+i)),'mov QWORD PTR [rsp+'+8*i+'],r10');}
  lines.push('mov QWORD PTR [savedStack],rsp','test rsp,15','jne failed','call target','cmp rsp,QWORD PTR [savedStack]','jne failed','mov QWORD PTR [rsp+48h],rax');
  for(const [i,r]of regs.entries())lines.push('mov r10,'+literal(sent(i)),'cmp '+r+',r10','jne failed');
  for(let i=6;i<=15;i++)lines.push('movdqu xmm0,XMMWORD PTR [v'+i+']','pcmpeqb xmm0,xmm'+i,'pmovmskb r10d,xmm0','cmp r10d,0FFFFh','jne failed');
  for(let i=0;i<4;i++)lines.push('mov r10,'+literal(sent(20+i)),'cmp QWORD PTR [rsp+'+8*i+'],r10','jne failed');
  lines.push('mov rax,QWORD PTR [rsp+48h]','ENDM');
  lines.push('start PROC','and rsp,-16','sub rsp,80h','mov QWORD PTR [rsp+40h],0','nextpair:');
  const args=['mov r10,QWORD PTR [rsp+40h]','shl r10,4','lea r11,pairs','mov rcx,QWORD PTR [r11+r10]','mov rdx,QWORD PTR [r11+r10+8]'];
  lines.push(...args,'probe pairi32','mov r10,QWORD PTR [rsp+40h]','lea r11,results','mov QWORD PTR [r11+r10*8],rax',
    ...args,'probe pairref','mov r10,QWORD PTR [rsp+40h]','lea r11,results','cmp QWORD PTR [r11+r10*8],rax','jne failed',
    'inc QWORD PTR [rsp+40h]','cmp QWORD PTR [rsp+40h],'+inputs.length,'jb nextpair',
    'mov ecx,-11','call GetStdHandle','mov rcx,rax','lea rdx,results','mov r8d,'+inputs.length*8,'lea r9,[rsp+30h]',
    'mov QWORD PTR [rsp+20h],0','call WriteFile','test eax,eax','je failed',
    'cmp DWORD PTR [rsp+30h],'+inputs.length*8,'jne failed','xor ecx,ecx','call ExitProcess',
    'failed:','mov ecx,111','call ExitProcess','int 3','start ENDP','END');
  return {source:lines.join('\n')+'\n',inputs};
}
module.exports={fixtures,rangeFixtures,reduced,baseFixtures,extraFixtures,compoundFixtures,adjustmentFixtures,adjustmentEligible,expected,interpreted,reference,caller};
