'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {run}=require('../../../runelle/pure');
const {permit,boolPermit,target,select,plan,authorize,reference,decode,boolReference,decodeBool}=require('./contract');
const hash=b=>createHash('sha256').update(b).digest('hex');
function trusted(file,digest) {
  const text=fs.readFileSync(path.join(__dirname,file),'utf8').replaceAll('\r\n','\n');
  assert.equal(hash(text),digest);
  return text;
}
const example=trusted('division.runelle','8fc28b382ff3d2169e8b46949e4d680ef671d4f1b868caaee223cfd1a265354f');
const min=-2147483648,max=2147483647;
const cases=[[-17,5],[17,-5],[-17,-5],[1,2],[0,-1],[0,0],[1,0],[min,0],[max,0],
  [min,-1],[min,1],[min,2],[min,min],[max,min],[max,1],[max,-1],[max,max]];
const budgets=[0,1,2,3,4,10000];
const sources=cases.map(([x,y],i)=>i?'program return div('+x+','+y+')':example);
const negate=trusted('negate.runelle','8134088a5d52693057835a7658a2df2e399d4780d46d319165b337673b5ff592');
const corpus=sources.map((s,i)=>({s,ticket:permit,args:cases[i],cost:3,symbol:'runelle_demo_div'}));
corpus.splice(1,0,{s:negate,ticket:boolPermit,args:[false],cost:2,symbol:'runelle_demo_not'});
corpus.push({s:'program return not(true)',ticket:boolPermit,args:[true],cost:2,symbol:'runelle_demo_not'});
function oracle(s,budget,bool) {
  if (budget!==10000) {
    const expr=s.slice(s.indexOf('return')+6);
    s='program fn pad(x:Bool,i:Int)->Bool{return x} return if repeat('+
      (9996-budget)+',true,pad){'+expr+'}else{'+(bool?'false':'0')+'}';
  }
  try {return {value:run(s)};}
  catch (e) {
    assert(['Overflow','Division','Limit'].includes(e.detail?.code));
    return {fault:e.detail.code};
  }
}
test('exact division contract, target, operation and canonical status protocol',()=>{
  authorize(permit,target);
  assert.throws(()=>run('program return runelle_demo_div(1,2)'),e=>e.detail?.code==='Unknown');
  for (const edit of [
    s=>s.version++,s=>s.target='arm64-apple-darwin',s=>s.name='unknown',
    s=>s.params.reverse(),s=>s.params.pop(),s=>s.params[0].type='Ptr',
    s=>s.params[1].type='UInt32',s=>s.params[0].direction='inout',
    s=>s.returns.fields.reverse(),s=>s.returns.fields[1].type='Bool',
    s=>s.variadic=true,s=>s.maxCallBytes++,s=>s.library='other',s=>s.callback=true
  ]) {
    const spec=JSON.parse(permit); edit(spec);
    assert.throws(()=>plan(example,JSON.stringify(spec),target),/Denied/);
  }
  assert.throws(()=>authorize({toString(){throw Error('unexpected coercion');}},target),/Denied/);
  for (const t of ['win32-x64','arm64-apple-darwin',null]) assert.throws(()=>authorize(permit,t),/Target/);
  for (const expr of ['add(1,2)','div(div(1,0),1)','div(1,add(2,3))','eq(1,2)'])
    assert.throws(()=>plan('program return '+expr,permit,target),/Shape/);
  assert.throws(()=>plan('program fn x()->Int{return 1} return div(1,1)',permit,target),/Shape/);
  for (const n of [max+1,min-1,true,NaN,1.5,0n,null]) assert.throws(()=>reference(n,1),/Range/);
  for (const [s,v] of [[-1,0],[3,0],[1,2],[2,-1],[0,max+1],[0,min-1],[0,false]])
    assert.throws(()=>decode(s,v),/Protocol/);
});
test('static selection rejects mismatched signatures and noncanonical Bool',()=>{
  assert.throws(()=>run('program return runelle_demo_not(true)'),e=>e.detail?.code==='Unknown');
  for (const [s,ticket] of [[negate,permit],[example,boolPermit],
    ['program return not(not(false))',boolPermit],['program return eq(1,2)',boolPermit]])
    assert.throws(()=>select(s,ticket,target),/Shape/);
  for (const edit of [s=>s.name='runelle_demo_div',s=>s.name='__proto__',
    s=>s.params[0].type='UInt8',s=>s.params[0].direction='out',s=>s.params=[],
    s=>s.returns='Int32',s=>s.maxCallBytes++,s=>s.target='other',s=>s.library='libc']) {
    const bad=JSON.parse(boolPermit); edit(bad);
    assert.throws(()=>select(negate,JSON.stringify(bad),target),/Denied/);
  }
  assert.throws(()=>select(negate,boolPermit,'linux-arm64'),/Target/);
  for (const x of [0,1,2,null,{},'true']) assert.throws(()=>boolReference(x),/Range/);
  for (const x of [-1,2,255,256,true,null]) assert.throws(()=>decodeBool(0,x),/Protocol/);
  assert.throws(()=>decodeBool(1,0),/Protocol/);
  const row=select(negate,boolPermit,target);
  assert.throws(()=>{row.symbol='other';},TypeError);
  assert.throws(()=>{row.args[0]=true;},TypeError);
});
function qualifyData() {
  return corpus.map(({s,ticket,args,cost,symbol})=>{
    const row=select(s,ticket,target);
    const bool=ticket===boolPermit;
    assert.deepEqual(row,{op:bool?'not':'div',symbol,visits:cost,args});
    const expected=bool?boolReference(...args):reference(...args);
    for (const fuel of budgets)
      assert.deepEqual(oracle(s,fuel,bool),fuel<cost?{fault:'Limit'}:expected);
    return row;
  });
}

// No source or native object parameter on the executable path.
function driver(args,budgets) {
  const out=['.intel_syntax noprefix','.text','.globl _start','_start:',
    'test rsp,15','jnz .Lbad','sub rsp,16'];
  for (const i of args.keys()) for (const fuel of budgets) {
    // Private probe only. Record = status, value, spent, completed C calls.
    out.push('mov edi,'+fuel,'call .Lcase'+i,'mov [rsp],rax','mov [rsp+8],edx','mov [rsp+12],ecx',
      'mov eax,1','mov edi,1','mov rsi,rsp','mov edx,16','syscall','cmp rax,16','jne .Lbad');
  }
  out.push('pxor xmm0,xmm0','movdqa [rsp],xmm0','xor edi,edi','jmp .Lexit',
    '.Lbad: mov edi,1','.Lexit: mov eax,60','syscall','ud2');
  return out;
}
function caller() {
  const args=qualifyData();
  const out=driver(args,budgets);
  args.forEach(({op,symbol,visits,args:[x,y]},i)=>{
    // Literal arguments cannot fault. Exhaust a short prefix before any call.
    out.push('.Lcase'+i+':','cmp edi,'+visits,'jb .Llimit','sub rsp,8');
    if (op==='not') {
      // Ignore unspecified upper bits. Reject a noncanonical byte before
      // adapting the Bool to the probe's high-word value and zero status.
      out.push('mov edi,'+Number(x),'call '+symbol,'movzx eax,al',
        'cmp eax,1','ja .Lbad','shl rax,32');
    } else {
      assert.equal(op,'div');
      out.push('mov edi,'+x,'mov esi,'+y,'call '+symbol);
    }
    out.push('add rsp,8','mov edx,'+visits,'mov ecx,1','ret');
  });
  out.push('.Llimit: mov edx,edi','xor ecx,ecx','mov eax,3','ret',
    '.section .note.GNU-stack,"",@progbits');
  return out.join('\n')+'\n';
}
const {profile,compose}=require('./contract');
const {lower}=require('../../scalar');
const mixed=trusted('compose.runelle','1fca7dbb469bcee89fde1304992ecd37d4dc47b1ca34d070a74c7bfd8c05d2ef');
const programs=[mixed,...[
  'if not(true){div(1,0)}else{div(15,div(-8,2))}',
  'div(div(1,0),div(-2147483648,-1))',
  'div(div(-2147483648,-1),div(1,0))',
  'div(div(27,3),div(0,0))',
  'div(-2147483648,div(-3,2))',
  'div(div(6,3),div(1,2))',
  'not(if not(true){false}else{not(false)})',
  'div(if not(false){-30}else{0},if not(true){0}else{5})',
  'not('.repeat(8)+'true'+')'.repeat(8),
  'div(div(div(64,2),div(8,2)),div(div(4,1),div(4,2)))'
].map(expr=>'program return '+expr)];
const cuts=[...Array(16).keys(),10000];

test('closed composition requires both exact descriptors and bounded verified shapes',()=>{
  for (const grant of [permit,boolPermit,'[]',JSON.stringify([boolPermit,permit]),
    JSON.stringify([permit,permit]),profile+' ',null,{}])
    assert.throws(()=>compose(mixed,grant,target),/Denied/);
  assert.throws(()=>compose(mixed,profile,'win32-x64'),/Target/);
  for (const expr of ['1','not('.repeat(9)+'true'+')'.repeat(9),
    'div('.repeat(8)+'1'+',1)'.repeat(8),'if true{div(1,2)}else{add(1,2)}'])
    assert.throws(()=>compose('program return '+expr,profile,target),/Shape/);
  for (const expr of ['not(1)','div(1,true)','runelle_demo_div(1,2)','div(1)'])
    assert.throws(()=>compose('program return '+expr,profile,target));
  assert.throws(()=>compose(mixed.padEnd(129),profile,target),/Source/);
  assert.throws(()=>compose('program fn f()->Int{return 0} return div(1,1)',profile,target),/Shape/);
  const tree=compose(mixed,profile,target);
  assert.throws(()=>{tree.args[1].args.reverse();},TypeError);
  assert.throws(()=>{tree.args[0].symbol='other';},TypeError);
});

// Independent evaluation on scalar IR without the binding plan or frame layout.
// Number sites in source preorder, then collect completed calls in runtime order.
function model(source,sites) {
  const root=lower(source)[0][2];
  const ids=new Map();
  function index(node) {
    ids.set(node,ids.size+1);
    node[3].forEach(index);
    if (node[0]==='div' || node[0]==='not')
      sites.push({symbol:'runelle_demo_'+node[0]});
  }
  index(root);
  return cuts.map(fuel=>{
    let spent=0,trace=0,calls=0;
    function evaluate(node) {
      if (spent===fuel) throw 'Limit';
      spent++;
      const [op,type,value,a]=node;
      if (op==='const') return type==='Bool'?Boolean(value):value;
      if (op==='if') return evaluate(a[evaluate(a[0])?1:2]);
      const values=a.map(evaluate);
      const r=op==='div'?reference(...values):boolReference(...values);
      trace=(trace*16+ids.get(node))>>>0;
      calls++;
      if (r.fault) throw r.fault;
      return r.value;
    }
    let result;
    try {result={value:evaluate(root)};}
    catch (fault) {
      assert(['Limit','Division','Overflow'].includes(fault));
      result={fault};
    }
    assert.deepEqual(result,oracle(source,fuel,root[1]==='Bool'));
    return {result,spent,trace,calls};
  });
}

// Case frame: remaining visits, spent visits, call trace, then 15 unique
// four-byte value slots. Entry rsp is 8 mod 16, so subtracting 72 aligns calls.
function composedCaller() {
  const roots=programs.map(source=>compose(source,profile,target));
  const out=driver(roots,cuts);
  const mem=node=>'DWORD PTR [rsp+'+(12+node.slot*4)+']';
  roots.forEach((root,i)=>{
    out.push('.Lcase'+i+':','sub rsp,72','mov [rsp],edi','mov QWORD PTR [rsp+4],0');
    function emit(node) {
      const {op,args,slot,symbol}=node;
      out.push('cmp DWORD PTR [rsp],0','je .Llimit','dec DWORD PTR [rsp]','inc DWORD PTR [rsp+4]');
      if (op==='const') out.push('mov eax,'+node.value);
      else if (op==='if') {
        const label='.Lbranch'+i+'_'+slot;
        emit(args[0]);
        out.push('test eax,eax','jz '+label);
        emit(args[1]);
        out.push('jmp '+label+'end',label+':');
        emit(args[2]);
        out.push(label+'end:');
      } else {
        args.forEach(emit);
        out.push('mov edi,'+mem(args[0]));
        if (op==='div') out.push('mov esi,'+mem(args[1]));
        out.push('call '+symbol,'shl DWORD PTR [rsp+8],4','or DWORD PTR [rsp+8],'+(slot+1));
        if (op==='div') {
          out.push('test eax,eax','jz .Lsuccess'+i+'_'+slot,
            'cmp rax,2','ja .Lbad','jmp .Ldone','.Lsuccess'+i+'_'+slot+':','shr rax,32');
        } else out.push('movzx eax,al','cmp eax,1','ja .Lbad');
      }
      out.push('mov '+mem(node)+',eax');
    }
    emit(root);
    out.push('shl rax,32','jmp .Ldone');
  });
  out.push('.Llimit: mov eax,3','.Ldone: mov edx,[rsp+4]','mov ecx,[rsp+8]','pxor xmm0,xmm0');
  for (let n=0;n<64;n+=16) out.push('movdqa [rsp+'+n+'],xmm0');
  out.push('mov QWORD PTR [rsp+64],0','add rsp,72','ret','.section .note.GNU-stack,"",@progbits');
  return out.join('\n')+'\n';
}
function checkComposition(records,expected) {
  assert.equal(records.length,expected.length*16);
  let calls=0,limits=0,faults=0;
  expected.forEach(({result,spent,trace,calls:n},i)=>{
    const j=i*16,status=records.readInt32LE(j),value=records.readInt32LE(j+4);
    assert.equal(records.readUInt32LE(j+8),spent);
    assert.equal(records.readUInt32LE(j+12),trace);
    if (result.fault==='Limit') {
      assert.deepEqual([status,value],[3,0]);
      limits++;
    } else {
      const decodeResult=typeof result.value==='boolean'?decodeBool:decode;
      assert.deepEqual(decodeResult(status,value),result);
      if (result.fault) faults++;
    }
    calls+=n;
  });
  console.log({compositions:programs.length,records:expected.length,calls,limits,faults});
}
const original={
  'caller.o':'1b370e984e8baef68abdf70121cf6db01eb77013cf698a11dd1bf47ad6e930c7',
  'negate.o':'bc095f2f97aac0adc60525cebe0608a19258c455ed75856d4d84215583eaad6e',
  'leaf.o':'a876606cef9957bc4f43d7bd428574e030355d33354560d373b24c664e9f8867',
  'probe':'4eadede2e3321c7d027603640a8405a5d5f31bbcf88332f3afa65bab96fe41c0'
};
const composed={...original,
  'caller.o':'9bee1ecdd69ab9c4400898f322d1c6bcbb48e6b571a57e991f872bc594fb1081',
  probe:'edabf57e63cac2ddde171d7fb1b45a3ba69458e701cb262b35ce97150d1b122e'
};
test('static SysV C bindings against checked scalar sources',()=>qualify(false));
test('composed SysV C calls, selected paths and ordered failures',()=>qualify(true));
function qualify(nested) {
  const pins=nested?composed:original;
  function gate(name,bytes) {
    assert.equal(hash(bytes),pins[name],'unqualified '+name);
  }
  const sites=nested?[]:corpus;
  const expected=nested?programs.flatMap(s=>model(s,sites)):null;
  // Hand-counted mixed source. Site 11 in the discarded arm never runs.
  if (nested) {
    assert.deepEqual(expected[9],{result:{fault:'Limit'},spent:9,trace:0x25,calls:2});
    assert.deepEqual(expected[10],{result:{value:14},spent:10,trace:0x2584,calls:4});
  }
  const assembly=nested?composedCaller():caller();
  if (process.platform!=='linux'||process.arch!=='x64') {
    assert.throws(()=>authorize(permit,process.platform+'-'+process.arch),/Target/);
    console.log('Host refused. Data checks only.');
    return;
  }
  const source=trusted('leaf.c','ded8e3c2189cbef47e6dc89dfd6bdd4953eeabf35987d5fa45228751b7ccd510');
  const ref=trusted('reference.s','c47d657703cfdf55e9dbd3907087ff1cb16b6bdbf446785ec05152df08f2d05c');
  const boolSource=trusted('negate.c','a39fa33fc2d311c63dec5b875349f995f66b393434b53627872be61649d3f03e');
  const boolRef=trusted('negate.s','8403eb655e4d8a08f74d3866a692a014f6307835e462c5b7655ebfe6d23efcc7');
  const cwd=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'static-div-'));
  const tool=(file,args,input)=>execFileSync('/usr/bin/'+file,args,{cwd,input,timeout:5000,
    env:{PATH:'/usr/bin:/bin',LC_ALL:'C',TMPDIR:cwd}});
  const read=f=>fs.readFileSync(path.join(cwd,f));
  try {
    assert.equal(String(tool('gcc',['-dumpmachine'])).trim(),'x86_64-linux-gnu');
    tool('as',['--64','-o','caller.o'],assembly);
    for (const [obj,asm,symbol,c,referenceText] of [
      ['leaf.o','ref.o','runelle_demo_div',source,ref],
      ['negate.o','boolref.o','runelle_demo_not',boolSource,boolRef]]) {
      tool('gcc',['-std=c11','-O2','-Wall','-Werror','-ffreestanding','-fno-ident',
        '-fno-asynchronous-unwind-tables','-fno-stack-protector','-fno-pie',
        '-fcf-protection=none','-x','c','-c','-','-o',obj],c);
      tool('as',['--64','-o',asm],referenceText);
      for (const name of [obj,asm]) {
        assert.match(String(tool('readelf',['-r',name])),/There are no relocations/);
        assert.equal(String(tool('nm',['-g',name])).trim(),'0000000000000000 T '+symbol);
        tool('objcopy',['-O','binary','-j','.text',name,name+'.bin']);
      }
      assert.deepEqual(read(obj+'.bin'),read(asm+'.bin'));
      gate(obj,read(obj));
    }
    const imports=String(tool('nm',['-u','caller.o'])).trim().split(/\n\s*/);
    assert.deepEqual(imports,['U runelle_demo_div','U runelle_demo_not']);
    const reloc=String(tool('readelf',['-Wr','caller.o'])).split('\n').filter(s=>s.includes('R_X86_64'));
    assert.deepEqual(reloc.map(s=>/R_X86_64_PLT32\s+0+ (\w+) - 4$/.exec(s)?.[1]),
      sites.map(c=>c.symbol));
    gate('caller.o',read('caller.o'));
    for (const [name,...objs] of [['probe','leaf.o','negate.o'],['control','ref.o','boolref.o']]) {
      tool('ld',['-static','-s','--build-id=none','-z','noexecstack','-e','_start','-o',name,'caller.o',...objs]);
      const headers=String(tool('readelf',['-Wl',name]));
      assert.doesNotMatch(headers,/INTERP|DYNAMIC|RWE/);
      assert.match(headers,/GNU_STACK.*RW /);
      assert.match(String(tool('readelf',['-r',name])),/There are no relocations/);
    }
    assert.deepEqual(read('probe'),read('control'));
    for (const name of Object.keys(pins)) {
      const bytes=read(name);
      gate(name,bytes);
      for (const i of [0,18,24,bytes.length-1]) {
        const bad=Buffer.from(bytes); bad[i]^=1;
        assert.throws(()=>gate(name,bad),/unqualified/);
      }
    }
    // Resolve each call site in source order and compare the linked bodies.
    tool('objcopy',['-O','binary','-j','.text','probe','linked.bin']);
    const text=read('linked.bin');
    const listing=String(tool('objdump',['-d','-Mintel','probe']));
    const base=parseInt(listing.match(/^\s*([0-9a-f]+):/m)[1],16);
    const callsTo=listing.split('\n').filter(line=>/\bcall\b/.test(line));
    assert.equal(callsTo.length,sites.length+(nested?expected.length:corpus.length*budgets.length));
    assert(callsTo.every(line=>/call\s+0x[0-9a-f]+$/.test(line)));
    const targets=callsTo.slice(-sites.length).map(s=>parseInt(s.split('0x').pop(),16)-base);
    for (const [i,row] of sites.entries()) {
      const body=read(row.symbol==='runelle_demo_div'?'ref.o.bin':'boolref.o.bin');
      assert(targets[i]>=0 && targets[i]+body.length<=text.length);
      assert.deepEqual(text.subarray(targets[i],targets[i]+body.length),body);
    }
    assert.equal(new Set(targets).size,2);
    const records=execFileSync('./probe',[],{cwd,env:{},timeout:2000,maxBuffer:4096});
    if (nested) return checkComposition(records,expected);
    assert.equal(records.length,corpus.length*budgets.length*16);
    let at=0,calls=0;
    for (const {args,cost,ticket} of corpus) for (const fuel of budgets) {
      const status=records.readInt32LE(at),value=records.readInt32LE(at+4);
      assert.equal(records.readUInt32LE(at+8),Math.min(cost,fuel));
      const count=records.readUInt32LE(at+12);
      assert.equal(count,Number(fuel>=cost));
      if (fuel<cost) assert.deepEqual([status,value],[3,0]);
      else if (ticket===boolPermit) assert.deepEqual(decodeBool(status,value),boolReference(...args));
      else assert.deepEqual(decode(status,value),reference(...args));
      calls+=count; at+=16;
    }
    console.log({programs:corpus.length,records:at/16,calls,limited:at/16-calls});
  } finally {fs.rmSync(cwd,{recursive:true,force:true});}
}
