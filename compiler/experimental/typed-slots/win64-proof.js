'use strict';
// Cross-link fixed data only. No image loader, runner or supplied inputs.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {validateModule}=require('../../../ir/validator');
const {evaluateModule}=require('../../../ir/evaluator');
const {compileWindows}=require('./index');
const hash=b=>createHash('sha256').update(b).digest('hex');

// Independent textual oracle from SSA definition order, without slot plans.
function assembly(mod) {
  validateModule(mod);
  const lines=['.intel_syntax noprefix','.text'];
  const emit=(...ops)=>lines.push(...ops);
  const offsets=new Map();
  let seq=0,prefix;
  const arg=i=>'DWORD PTR [rsp+'+(32+i*8)+']';
  function addr(id) {
    const d=offsets.get(id);
    assert(d>=4 && d<=128);
    return 'DWORD PTR [rbp-'+d+']';
  }
  function invoke(id) {
    emit('call F'+id,'test r9d,r9d','{disp32} jne '+prefix+'done');
  }
  function visit(block) {
    for (const v of block.instructions) {
      const n=++seq;
      if(v.cost)emit('sub r11d,'+v.cost,'{disp32} jb '+prefix+'exhausted');
      if(v.op==='charge')continue;
      if(v.op==='const') emit('mov eax,'+v.value);
      else if(v.op==='param') emit('mov eax,DWORD PTR [rbp+'+(48+8*v.index)+']');
      else if(v.op==='repeat') {
        emit('mov ecx,'+addr(v.count),'cmp ecx,10000','{disp32} ja '+prefix+'invalid',
          'mov eax,'+addr(v.seed),'mov '+arg(0)+',eax','mov '+arg(1)+',0',
          'iterate'+n+':','mov ecx,'+addr(v.count),'cmp '+arg(1)+',ecx','{disp32} jae finish'+n);
        invoke(v.callee);
        emit('mov '+arg(0)+',eax','inc '+arg(1),'{disp32} jmp iterate'+n,'finish'+n+':','mov eax,'+arg(0));
      } else if(v.op==='call') {
        v.args.forEach((id,i)=>emit('mov eax,'+addr(id),'mov '+arg(i)+',eax'));
        invoke(v.callee);
      } else if (v.op==='copy') emit('mov eax,'+addr(v.src));
      else if (v.op==='not') emit('mov eax,'+addr(v.operand),'xor eax,1');
      else if (v.op==='if') {
        emit('mov eax,'+addr(v.cond),'test eax,eax','{disp32} je false'+n);
        visit(v.then);
        emit('{disp32} jmp join'+n,'false'+n+':');
        visit(v.else);
        emit('join'+n+':');
      } else {
        emit('mov eax,'+addr(v.lhs),'mov ecx,'+addr(v.rhs));
        switch(v.op) {
          case 'eq': case 'lt':
            emit('cmp eax,ecx',v.op==='eq'?'sete al':'setl al','movzx eax,al');
            break;
          case 'div':
            emit('test ecx,ecx','{disp32} je '+prefix+'division','cmp ecx,-1','{disp32} jne ok'+n,
              'cmp eax,-2147483648','{disp32} je '+prefix+'overflow','ok'+n+':','cdq','idiv ecx');
            break;
          case 'add': case 'sub': case 'mul':
            emit((v.op==='mul'?'imul':v.op)+' eax,ecx','{disp32} jo '+prefix+'overflow');
            break;
          default: assert.fail('Unsupported slot oracle');
        }
      }
      assert(!offsets.has(v.id));
      offsets.set(v.id,4*(offsets.size+1));
      emit('mov '+addr(v.id)+',eax');
    }
    emit('mov eax,'+addr(block.terminator.value));
  }
  for(const i of [mod.entry,...Array.from({length:mod.entry},(_,k)=>k)]) {
    offsets.clear();
    prefix='L'+i+'_';
    emit('F'+i+':','push rbp','sub rsp,'+size,'lea rbp,[rsp+'+size+']');
    if(i===mod.entry) emit('mov r10d,ecx','mov r11d,ecx','xor r9d,r9d','cmp ecx,10000',
      '{disp32} ja '+prefix+'exhausted');
    visit(mod.functions[i].body);
    emit('{disp32} jmp '+prefix+'done',prefix+'overflow: mov r9d,1','{disp32} jmp '+prefix+'fault',
      prefix+'division: mov r9d,2','{disp32} jmp '+prefix+'fault',
      prefix+'exhausted: xor r11d,r11d',prefix+'invalid: mov r9d,3',prefix+'fault: xor eax,eax',
      prefix+'done:');
    if(i===mod.entry) emit('sub r10d,r11d','shl r10,32','or rax,r10','shl r9,48','or rax,r9');
    emit('add rsp,'+size,'pop rbp','ret');
  }
  return lines.join('\n')+'\n';
}

// Read the linked PE section table, using the exception directory for
// ranges and the independent assembler's symbol table for boundaries.
function checkPE(pe,text,starts) {
  const u32=p=>pe.readUInt32LE(p),u16=p=>pe.readUInt16LE(p);
  const h=u32(60),opt=h+24,sections=opt+u16(h+20);
  assert.equal(u16(0),0x5a4d);
  assert.equal(u32(h),0x4550);
  assert.equal(u16(h+4),0x8664);
  assert.equal(u16(opt),0x20b);
  const entries=new Map();
  for(let i=0;i<u16(h+6);i++) {
    const p=sections+40*i;
    const name=pe.toString('ascii',p,p+8).split('\0')[0];
    assert(!entries.has(name));
    const size=u32(p+8),off=u32(p+20),flags=u32(p+36);
    assert(size<=u32(p+16) && off+size<=pe.length);
    assert.equal(!!(flags&0x20000000),name==='.text');
    if(['.text','.pdata','.xdata'].includes(name)) assert.equal(flags>>>30,1);
    entries.set(name,{rva:u32(p+12),data:pe.subarray(off,off+size),off});
  }
  const t=entries.get('.text'),p=entries.get('.pdata'),x=entries.get('.xdata');
  assert.equal(u32(opt+16),t.rva);
  assert(t.data.subarray(0,text.length).equals(text));
  assert.equal(u32(opt+112+24),p.rva);
  assert.equal(u32(opt+112+28),12*starts.length);
  assert.equal(p.data.length,12*starts.length);
  for(const [i,start] of starts.entries()) {
    assert.equal(p.data.readUInt32LE(12*i),t.rva+start);
    assert.equal(p.data.readUInt32LE(12*i+4),t.rva+(starts[i+1]??text.length));
    assert.equal(p.data.readUInt32LE(12*i+8),x.rva);
  }
  assert.deepEqual([...x.data],[1,16,3,0,8,1,size/8,0,1,5<<4,0,0]);
  assert(entries.get('.idata').data.every(v=>v===0));
  return [t.off,t.off+text.length-1,p.off,p.off+4,p.off+8,x.off+6];
}

const match=process.argv[2]==='--local-match';
const local=match||process.argv[2]==='--local-forms';
const allocated=process.argv[2]==='--allocated';
const four=process.argv[2]==='--four-sites';
const wide=local||allocated||four||process.argv[2]==='--wide-pairs';
const size=wide?288:224;
const pairs=wide||process.argv[2]==='--pairs';
assert.deepEqual(process.argv.slice(2),match?['--local-match']:local?['--local-forms']:allocated?['--allocated']:four?['--four-sites']:wide?['--wide-pairs']:pairs?['--pairs']:[]);
assert.equal(process.cwd(),join(__dirname,'../../..'));
const dir=fs.mkdtempSync('/tmp/typed-pe-');
const read=name=>fs.readFileSync(join(dir,name));
const run=(cmd,args,input)=>execFileSync(cmd,args,{cwd:dir,timeout:10000,input,
  env:{PATH:'/usr/bin:/bin',LC_ALL:'C'}}).toString();
try {
  const rows=match?require('./local-match-fixtures').profile().rows:local?require('./local-form-fixtures').profile().rows:allocated?require('./allocated-fixtures').allocatedRows():four?require('./four-fixtures').fourRows():wide?require('./wide-pair-fixtures').widePairSources():pairs?[...require('./source-fixtures').sourceCases(),...require('./pair-fixtures').pairRows()]
    :[...require('./fixtures').fixed(),...require('./call-fixtures').callCases(),
    ...require('./repeat-fixtures').repeatCases()];
  assert.equal(rows.length,match?32:(local||four)?28:wide?48:pairs?112:93);
  let observations=0;
  for(const [name,mod,fixture] of rows) {
    const {object,type}=((local||allocated)?require('./index').compileWindowsAllocated:four?require('./index').compileWindowsFour:wide?require('./index').compileWindowsWidePair:pairs?require('./index').compileWindowsPair:compileWindows)(mod,'windows-x64');
    if(pairs){
      const {source,opt}=fixture;
      const args=[join(__dirname,'win64-source.js'),'windows-x64',match?'--local-match':local?'--local-forms':allocated?'--allocated':four?'--four-sites':wide?'--wide-pairs':'--two-repeats'];
      if(opt)args.push('--optimize');
      assert.deepEqual(execFileSync(process.execPath,args,{input:source,timeout:10000}),object);
      if(!wide&&!fixture.trace)assert.deepEqual(compileWindows(mod,'windows-x64').object,object);
    }
    assert.equal(type,mod.functions[mod.entry].returnType);
    run('as',['--64','-o','reference.o'],assembly(mod));
    assert.match(run('readelf',['-r','reference.o']),/There are no relocations/);
    run('objcopy',['-O','binary','-j','.text','reference.o','reference.bin']);
    const text=read('reference.bin');
    const starts=run('nm',['-n','reference.o']).split('\n').filter(l=>/ t F\d+$/.test(l)).map(l=>parseInt(l,16));
    assert.equal(starts.length,mod.functions.length);
    assert.equal(starts[0],0);
    assert.equal(object.readUInt32LE(36),text.length);
    assert(object.subarray(140,140+text.length).equals(text),name);
    fs.writeFileSync(join(dir,'fixture.obj'),object);
    run('ld',['-mi386pep','--no-insert-timestamp','--fatal-warnings','--entry','rnslots','-o','fixture.pe','fixture.obj']);
    const pe=read('fixture.pe');
    if(pairs){
      run('ld',['-mi386pep','--no-insert-timestamp','--fatal-warnings','--entry','rnslots','-o','fixture.pe','fixture.obj']);
      assert.deepEqual(read('fixture.pe'),pe);
    }
    const changes=checkPE(pe,text,starts);
    if(pairs)require("./win64-linked").linked(pe,text,starts,wide);
    for(const at of changes) {
      const bad=Buffer.from(pe);
      bad[at]^=1;
      assert.throws(()=>checkPE(bad,text,starts),assert.AssertionError);
    }
    const observe=require('./win64-model').model(
      run('objdump',['-d','-Mintel','--no-show-raw-insn','fixture.obj']),starts,wide);
    const used=evaluateModule(mod).fuelUsed;
    const budgets=wide?new Set(require('./win64-wide').budgets):pairs?new Set(require('./pair-traces.json').budgets):new Set([0,1,2,3,4,5,7,15,31,64,127,128,129,5000,9997,9998,9999,10000,
      used-1,used,Math.min(10000,used+1)]);
    const trace=[];
    const raw=Buffer.alloc(8*budgets.size);
    const frozen=Buffer.alloc(8*budgets.size);
    for(const fuel of budgets) {
      const r=evaluateModule(mod,{fuel});
      if(local){
        assert.equal(r.fuelRemaining,Math.max(0,fuel-fixture.used),name);
        assert.equal(r.ok?r.value:r.fault,fuel<fixture.used?'Limit':fixture.want,name);
      }
      const code=r.ok?0:{Overflow:1,Division:2,Limit:3}[r.fault];
      const expected=(BigInt(code)<<48n)|(BigInt(fuel-r.fuelRemaining)<<32n)|BigInt(r.ok?r.raw>>>0:0);
      const packed=observe(fuel);
      assert.equal(packed,expected,name+' at '+fuel);
      if(pairs){
        assert.deepEqual(r,evaluateModule(fixture.original,{fuel}));
        const status=packed>>48n;
        const word=status?2147483647n+status:BigInt.asIntN(32,packed);
        frozen.writeBigInt64LE((word<<16n)|(BigInt(fuel)-((packed>>32n)&65535n)),trace.length*8);
      }
      raw.writeBigUInt64LE(packed,trace.length*8);
      trace.push([fuel,packed.toString(16)]);
      observations++;
    }
    if(pairs&&fixture.trace)assert.equal(hash(frozen),fixture.trace);
    const evidence=wide?{source:hash(fixture.source),starts,output:hash(raw)}:pairs?{source:hash(fixture.source),starts,observations:hash(frozen)}:{};
    console.log(JSON.stringify({name,...evidence,budgets:budgets.size,trace:hash(JSON.stringify(trace)),frames:starts.length,object:hash(object),pe:hash(pe)}));
  }
  console.log(rows.length,'offline PE checks passed,',observations,'modeled comparisons');
} finally { fs.rmSync(dir,{recursive:true,force:true}); }
