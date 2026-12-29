'use strict';
// Only fixed sources and the #196 synthetic corpus.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const assert=require('node:assert/strict');
const m=require('../form-ir').moduleText;
const {compileGenerationText,compileForwardText}=require('../form-native');
const {validate,linked}=require('../form-object-check');
const {run}=require('../../../runelle/pure');
const {full}=require('../form-text-cases'),{meter}=require('../form-forward-cases');
const sourceFile=f=>path.join(__dirname,'..',f);
const hash=b=>require('node:crypto').createHash('sha256').update(b).digest('hex');
const lastUse=process.argv.includes('--last-use');
const programs={statistics:full,meter};
if (lastUse) programs.scan=require('../form-last-use-cases').scan;
const confirm=process.argv.includes('--confirm'),rounds=confirm?12:7;
const cpu=fs.readFileSync('/proc/self/status','utf8').match(/Cpus_allowed_list:\s*(\S+)/)[1];
assert(/^\d+$/.test(cpu));
const meta={base:'2752a4bb4318ce0d7678e11205b57b16843576fd',cpu,model:os.cpus()[0].model,
  kernel:os.release(),node:process.version,rounds};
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
assert.equal(meta.corpus,'5f3e260421c960dc022465fc762c589540bf6904a7a5c8dc479e8a038bc9c287');
const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'forward-'));
const tool=(cmd,args,input)=>execFileSync(cmd,args,{input,cwd,timeout:30000});
const read=f=>fs.readFileSync(path.join(cwd,f));
const labels=name=>lastUse?[name==='statistics'?'generation':'forward','last-use']:['generation','forward'];
if (lastUse) meta.forwardBase='7b6b05d666f622e7de8c8bd5284d72e0a6616433';
const rows=['round,source,mode,order,implementation,calls,elapsed_ns,checksum'];
try {
  meta.tools=['cc','as','ld','objdump'].map(c=>String(tool(c,['--version'])).split('\n')[0]);
  tool('cc',['-O3','-std=c11','-Wall','-Werror','-DSINGLE_IMPL','-c',sourceFile('stats-bench/host.c'),'-o','host.o']);
  tool('as',['--64','--defsym','INPUT_FRAME=1','--defsym','TEXT_RESULT=1','-o','probe.o',sourceFile('form-probe.s')]);
  for (const [name,text] of Object.entries(programs)) {
    const names=labels(name);
    const baseline=lastUse&&name!=='statistics'?compileForwardText:compileGenerationText;
    const candidate=lastUse?require('../form-native').compileLastUseText:compileForwardText;
    const [src,units]=JSON.parse(text),wire=m.lower(text),expected=[],answers=[];
    meta[name]={source:hash(text)};
    for (const [i,{b}] of inputs.entries()) {
      const compute=m.prepare(text,wire,require('../form-input').encode(b));
      const result=compute(),end=result.spent,start=end-Buffer.byteLength(result.value);
      assert.equal(result.value,run(src,b,units));
      answers.push(result);
      const budgets=[0,1,2,8,15,24,36,50,100,random()%start,start-1,start,start+1,end-1,end,10000];
      budgets.forEach((fuel,j)=>{
        cuts.writeUInt32LE(fuel,4*(16*i+j));
        expected.push(require('../form-text').encode(compute(fuel)));
      });
    }
    for (const [i,compile] of [baseline,candidate].entries()) {
      const file=name+names[i],object=compile(text,wire,'linux-x64');
      meta[name][names[i]]=hash(object);
      if (!i && text===full) assert.equal(hash(object),'401af379a3b0b03759c1c6092f70e063123ffab30c8d999b341df8fbd424c31a');
      if (!i && lastUse && name==='meter') assert.equal(hash(object),'69b9f9ca2c64814199157e462c3c43559c1585542d82024801aaefa6189d0390');
      if (!i && lastUse && name==='scan') assert.equal(hash(object),'118c575bc5cd0ea920298cb2004cd2615b068ab7e1a775f487ab62fe77b168b3');
      tool('as',['--64','-o','ref.o'],require('../form-reference')(text,true,true,true,true,
        compile!==compileGenerationText,lastUse&&i===1));
      assert.match(String(tool('readelf',['-r','ref.o'])),/There are no relocations/);
      tool('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
      const code=read('ref.bin');
      validate(object,code);
      fs.writeFileSync(path.join(cwd,'program.o'),object);
      tool('cc',['host.o','probe.o','program.o','-Wl,-z,noexecstack,--fatal-warnings','-o',file]);
      linked(read(file),String(tool('nm',['-S',file])),String(tool('objdump',['-h',file])),code);
      assert.deepEqual(tool('./'+file,['check'],Buffer.concat([raw,cuts])),Buffer.concat(expected));
    }
    meta[name].checks=2*expected.length;
    meta[name].sums=[0,1].map(mode=>answers.slice(24).reduce((sum,{value,spent})=>sum+spent+value.length+
      (mode?Buffer.from(value).reduce((a,x)=>a+x,0):value.charCodeAt(0)),0));
  }
  const samples=Object.keys(programs).flatMap(s=>[[s,0],[s,1]]);
  for (let round=1;round<=rounds;round++) for (const [s,mode] of shuffle(samples)) {
    const repeats=(s==='meter'?700:400)*(confirm?3:1);
    for (const [order,impl] of shuffle(labels(s)).entries()) {
      const [elapsed,sum]=String(tool('./'+s+impl,['0','2',String(mode),String(repeats)],raw)).trim().split(' ').map(Number);
      assert.equal(sum,meta[s].sums[mode]);
      rows.push([round,s,mode?'full':'call',order,impl,repeats*12,elapsed,sum].join(','));
    }
  }
  const prefix=confirm?'confirm':'quick';
  fs.writeFileSync(prefix+'.json',JSON.stringify(meta,null,2)+'\n');
  fs.writeFileSync(prefix+'.csv',rows.join('\n')+'\n');
} finally { fs.rmSync(cwd,{recursive:true,force:true}); }
