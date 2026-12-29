'use strict';
// Run from a trusted checkout with taskset -c N node run.js [--check]
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {statistics,ascii,bounds}=require('../form-module-cases');
const {full}=require('../form-text-cases');
const m=require('../form-ir').moduleText;
const {compileText,compileDirectText}=require('../form-native');
const generation=process.argv.includes('--generation');
const borrow=generation||process.argv.includes('--borrow');
const paired=borrow || process.argv.includes('--direct');
const baseline=borrow?compileDirectText:compileText;
const candidate=borrow?require('../form-native').compileBorrowText:compileDirectText;
const {validate,linked}=require('../form-object-check');
const {encode,decode}=require('../form-text');
const frame=require('../form-input').encode;
const {parse,run,evaluate,snapshotInput}=require('../../../runelle/pure');
const units=[ascii,bounds];
const hash=b=>createHash('sha256').update(b).digest('hex');
const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'stats-'));
const file=f=>path.join(__dirname,f);
const tool=(cmd,args=[],input)=>execFileSync(cmd,args,{cwd,input,timeout:60000});
const read=f=>fs.readFileSync(path.join(cwd,f));
const rust=process.env.RUSTC||'rustc';
const meta={base:'0d304e9e9bf838bd79e940ebb80715051eded983',source:hash(statistics),node:process.version,
  cpu:os.cpus()[0].model,kernel:os.release(),affinity:fs.readFileSync('/proc/self/status','utf8').match(/Cpus_allowed_list:\s*(\S+)/)[1]};
const time=process.hrtime.bigint;
function measure(key,fn) {
  const start=time(),v=fn();
  meta[key+'Ms']=Number(time()-start)/1e6;
  return v;
}
let seed=7341;
function random() { seed=(Math.imul(seed,1664525)+1013904223)>>>0; return seed; }
function shuffle(xs) {
  for (let i=xs.length-1;i>0;i--) {
    const j=random()%(i+1);
    [xs[i],xs[j]]=[xs[j],xs[i]];
  }
  return xs;
}
const inputs=[],raw=Buffer.alloc(36*260),cuts=Buffer.alloc(36*16*4);
for (const n of [0,1,15,16,17,35,63,64,127,128,255,256]) {
  for (const kind of ['text','binary','digits']) {
    const b=Buffer.alloc(n);
    const pattern=Buffer.from('7 May 2026 / room 42\nrate=9.51% é ');
    for (let i=0;i<n;i++) b[i]=kind==='text'?pattern[i%pattern.length]:
      kind==='binary'?random()>>>24:48+(random()>>>8)%10;
    const off=inputs.length*260;
    raw.writeUInt32LE(n,off);b.copy(raw,off+4);
    inputs.push({b,kind});
  }
}
meta.corpus=hash(raw);
function build() {
  meta.cc=String(tool('cc',['--version'])).split('\n')[0];
  meta.rust=String(tool(rust,['-vV'])).trim();
  meta.tools=['as','ld','objdump'].map(c=>String(tool(c,['--version'])).split('\n')[0]);
  const wire=measure('lower',()=>m.lower(full));
  const obj=measure('compileAndBind',()=>baseline(full,wire,'linux-x64'));
  assert.deepEqual(obj,baseline(full,wire,'linux-x64'));
  tool('as',['--64','-o','ref.o'],require('../form-reference')(full,true,borrow));
  assert.match(String(tool('readelf',['-r','ref.o'])),/There are no relocations/);
  tool('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
  const code=read('ref.bin');
  validate(obj,code);
  meta.textBytes=code.length;meta.object=hash(obj);
  fs.writeFileSync(path.join(cwd,'main.o'),obj);
  const probe=fs.readFileSync(file('../form-probe.s'),'utf8');
  for (const suffix of ['','_c','_rust']) {
    const body=probe.replace(/\bprobe\b/g,'probe'+suffix)
      .replace('call execute','call '+(suffix?'checked'+suffix:'execute'));
    tool('as',['--64','--defsym','INPUT_FRAME=1',...(suffix?[]:['--defsym','TEXT_RESULT=1']),
      '-o','probe'+suffix+'.o'],body);
  }
  const flags=['-O3','-std=c11','-Wall','-Werror','-c'];
  measure('cObject',()=>tool('cc',[...flags,file('control.c'),'-o','control.o']));
  measure('rustStaticlib',()=>tool(rust,['--edition=2021','--crate-type=staticlib','-C','opt-level=3',
    '-C','overflow-checks=yes','-C','panic=abort',file('control.rs'),'-o','control.a']));
  measure('hostObject',()=>tool('cc',[...flags,file('host.c'),'-o','host.o']));
  measure('link',()=>tool('cc',['host.o','probe.o','probe_c.o','probe_rust.o','main.o','control.o',
    'control.a','-ldl','-lpthread','-lm','-Wl,-z,noexecstack,--fatal-warnings','-o','bench']));
  const exe=read('bench'),symbols=String(tool('nm',['-S','bench'])),sections=String(tool('objdump',['-h','bench']));
  const offset=linked(exe,symbols,sections,code);
  exe[offset]^=1;
  assert.throws(()=>linked(exe,symbols,sections,code));
  if (paired) {
    if (borrow) {
      meta.base='4305c92c58974ae504245b48b45c0915206ded61';
      meta.profile='Borrow1';
      assert.equal(meta.object,'4d69e681b827d8d207f66e7c85fbc3ad1d6218680da6b01b3d94c7d040b9e20b');
    } else {
      meta.base='e10473141166cf4264a28dd449893e241ebf9e92';
      assert.equal(meta.object,'d1c2153977bed4bed04aa2efb41cfbb1ec0f42286fd059e1a5a73f69183eacbe');
    }
    function alternative(build,exeName,key,delta) {
      const alt=build(full,wire,'linux-x64');
      assert.deepEqual(alt,build(full,wire,'linux-x64'));
      tool('as',['--64','-o','alt.o'],require('../form-reference')(full,true,true,borrow,delta));
      assert.match(String(tool('readelf',['-r','alt.o'])),/There are no relocations/);
      tool('objcopy',['-O','binary','-j','.text','alt.o','alt.bin']);
      const text=read('alt.bin');
      validate(alt,text);
      meta[key+'Object']=hash(alt);
      meta[key+'TextBytes']=text.length;
      fs.writeFileSync(path.join(cwd,'direct.o'),alt);
      tool('cc',['host.o','probe.o','probe_c.o','probe_rust.o','direct.o','control.o',
        'control.a','-ldl','-lpthread','-lm','-Wl,-z,noexecstack,--fatal-warnings','-o',exeName]);
      const image=read(exeName),sym=String(tool('nm',['-S',exeName])),sec=String(tool('objdump',['-h',exeName]));
      const start=linked(image,sym,sec,text);
      image[start]^=1;
      assert.throws(()=>linked(image,sym,sec,text));
    }
    alternative(candidate,'direct',generation?'borrow':'direct',false);
    if (generation) {
      meta.profile='Generation1';
      assert.equal(meta.borrowObject,'0f7e6117a858f35a7e5ed6278c79d71481d1151b6e855fc156d872211c7a22e9');
      alternative(require('../form-native').compileGenerationText,'generation','generation',true);
    }
  }
  measure('spawnEmptyHost',()=>tool('./bench'));
  return wire;
}

function verify(wire) {
  const expected=[];
  for (const [idx,row] of inputs.entries()) {
    const b=row.b,model=m.prepare(full,wire,frame(b));
    const {value,spent}=model(),pre=spent-Buffer.byteLength(value);
    const digits=Array.from(b).filter(x=>x>=48 && x<58);
    assert.equal(value,'bytes='+b.length+' digits='+digits.length+' digitSum='+digits.reduce((a,x)=>a+x-48,0));
    assert.equal(run(statistics,b,units),value);
    row.snapshot=snapshotInput(true,b);
    row.value=value;row.spent=spent;
    const budgets=[0,1,21,22,35,49,50,51,random()%pre,pre-1,pre,pre+1,spent-1,spent,spent+1,10000];
    for (const [i,fuel] of budgets.entries()) {
      cuts.writeUInt32LE(fuel,4*(idx*16+i));
      const answer=model(fuel);
      const at=statistics.lastIndexOf('return');
      const padded=statistics.slice(0,at)+'fn pad(v:Bool,i:Int)->Bool{return v} return if repeat('+
        (9996-fuel)+',true,pad){'+statistics.slice(at+6)+'}else{""}';
      let ref;
      try { ref={value:run(fuel===10000?statistics:padded,b,units)}; }
      catch(e) { ref={fault:e.detail.code}; }
      assert.deepEqual(answer,{...ref,spent:fuel<spent?Math.min(fuel,pre):spent});
      expected.push({answer,fuel,idx});
    }
  }
  const out=tool('./bench',['check'],Buffer.concat([raw,cuts]));
  assert.equal(out.length,expected.length*3*80);
  if (paired) {
    assert.deepEqual(tool('./direct',['check'],Buffer.concat([raw,cuts])),out);
    meta[generation?'borrowRecords':'directRecords']=expected.length;
    if (generation) {
      assert.deepEqual(tool('./generation',['check'],Buffer.concat([raw,cuts])),out);
      meta.generationRecords=expected.length;
    }
  }
  let pos=0;
  for (const {answer,fuel,idx} of expected) for (const lang of ['runelle','c','rust']) {
    const record=out.subarray(pos,pos+80);
    assert.deepEqual(decode(record,'String',fuel),answer,[lang,idx,fuel].join(' '));
    assert.deepEqual(record,encode(answer));
    pos+=80;
  }
  meta.comparisons=expected.length;meta.records=pos/80;
  meta.limits=expected.filter(x=>x.answer.fault==='Limit').length;
  console.log(JSON.stringify(meta,null,2));
}

try {
  const wire=build();
  const {root}=measure('parseInterpreter',()=>parse(statistics,units));
  verify(wire);
  if (!process.argv.includes('--check')) benchmark(root);
  if (!paired && process.argv.includes('--confirm')) boundary();
} finally { fs.rmSync(cwd,{recursive:true,force:true}); }

function benchmark(root) {
  assert(/^\d+$/.test(meta.affinity),'pin to one allowed CPU via taskset');
  const rounds=process.argv.includes('--confirm')?12:7;
  const labels=['runelle','c','rust','interpreter'],groups=['small','middle','large'];
  if (paired) labels[3]='direct';
  if (borrow) { labels[0]='direct'; labels[3]='borrow'; }
  if (generation) labels.push('generation');
  const rows=['round,group,mode,order,implementation,calls,elapsed_ns,ns_per_call,checksum'];
  const js=(group,mode,repeats)=>{
    const start=time();
    let checksum=0;
    for (let j=0;j<repeats;j++) for (let i=12*group;i<12*(group+1);i++) {
      const {b,snapshot}=inputs[i];
      const text=evaluate(root,[],mode?snapshotInput(true,b):snapshot);
      if (mode) {
        const buf=Buffer.alloc(64);
        const len=buf.write(text,'utf8');
        if (len!==text.length || !len) throw Error('invalid length');
        checksum+=len;
        for (let off=0;off<len;off++) {
          const c=buf[off];
          if (c<32 || c>126) throw Error('invalid byte');
          checksum+=c;
        }
        for (let off=len;off<64;off++) if (buf[off]) throw Error('invalid padding');
      } else checksum+=text.length+text.charCodeAt(0);
    }
    return [Number(time()-start),checksum/repeats];
  };
  const trial=(impl,g,mode,repeats)=>{
    if (paired && impl>=3) return String(tool(impl===4?'./generation':'./direct',['0',g,mode,repeats].map(String),raw))
      .trim().split(' ').map(Number);
    if (impl===3) return js(g,mode,repeats);
    return String(tool('./bench',[impl,g,mode,repeats].map(String),raw)).trim().split(' ').map(Number);
  };
  const pairs=groups.flatMap((_,g)=>[[g,0],[g,1]]);
  if (!paired) for (const [g,mode] of pairs) js(g,mode,3);
  for (let round=1;round<=rounds;round++) {
    for (const [g,mode] of shuffle(pairs)) {
      const order=shuffle(labels.map((_,i)=>i));
      for (const [i,impl] of order.entries()) {
        const n=paired?(rounds===12?3:1)*(impl===0 || impl>=3?[3600,1200,400][g]:[8000,4800,2000][g]):
          impl===3?[12,4,2][g]:impl===0?[900,300,100][g]:[4000,2400,1000][g];
        const [elapsed,checksum]=trial(impl,g,mode,n);
        const expected=inputs.slice(g*12,g*12+12).reduce((total,{value,spent})=>
          total+(!paired && impl===3?0:spent)+value.length+
          (mode?Buffer.from(value).reduce((a,x)=>a+x,0):value.charCodeAt(0)),0);
        assert.equal(checksum,expected);
        rows.push([round,groups[g],mode?'full':'call',i,labels[impl],n*12,elapsed,
          (elapsed/(n*12)).toFixed(3),checksum].join(','));
      }
    }
    console.log('round',round);
  }
  const prefix=(generation?'generation-':borrow?'borrow-':paired?'direct-':'')+(rounds===7?'quick':'confirm');
  fs.writeFileSync(prefix+'.csv',rows.join('\n')+'\n');
  fs.writeFileSync(prefix+'.json',JSON.stringify(meta,null,2)+'\n');
}

function boundary() {
  tool('cc',['-std=c11','-O3','-ffunction-sections','-fdata-sections','-Wl,--gc-sections',
    '-Wall','-Werror',file('boundary.c'),'-o','boundary']);
  const outcomes=inputs.map(({value,spent})=>encode({value,spent}));
  const csv=tool('./boundary',[],Buffer.concat([raw,...outcomes]));
  fs.writeFileSync('boundary.csv',csv);
}
