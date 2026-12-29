'use strict';
// Fixed workloads, pinned objects and the original single-implementation host.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const assert=require('node:assert/strict');
const {meter}=require('../form-forward-cases');
const {scan}=require('../form-last-use-cases');
const {run}=require('../../../runelle/pure');
const m=require('../form-ir').moduleText;
const {compileForwardText,compileLastUseText}=require('../form-native');
const {linked,validate}=require('../form-object-check');
const pinned=require('../stats-last-use/confirm.json');
const hash=b=>require('node:crypto').createHash('sha256').update(b).digest('hex');
const file=f=>path.join(__dirname,'..',f);
const cpu=fs.readFileSync('/proc/self/status','utf8').match(/Cpus_allowed_list:\s*(\S+)/)[1];
assert(/^\d+$/.test(cpu),'pin the process to one CPU');
const empty=process.argv.includes('--empty');
const prefix=empty?'empty':'sweep';
const sizes=[0,1,2,4,8,16,64,128,256],rounds=empty?12:7;
const meta={cpu,model:os.cpus()[0].model,kernel:os.release(),node:process.version,
  sizes,rounds,seed:21803,forward:pinned.forwardBase,lastUse:'c10452b5275cf423b6ba872a7ac193c3d278aa88'};
let seed=meta.seed;
function random() { seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed; }
function shuffle(list) {
  for (let i=list.length-1;i>0;i--) {
    const j=random()%(i+1);
    [list[i],list[j]]=[list[j],list[i]];
  }
  return list;
}
// Three fixed lengths per host input. Each 12-row timed group has one length.
const batches=[];
for (let i=0;i<sizes.length;i+=3) {
  const raw=Buffer.alloc(36*260),buffers=[];
  for (const n of sizes.slice(i,i+3)) for (let j=0;j<12;j++) {
    const b=Buffer.alloc(n),at=260*buffers.length;
    for (let k=0;k<n;k++) b[k]=j<4?[0,127,128,255][j]:j<8?
      (37*k+51*j)&255:random()>>>24;
    raw.writeUInt32LE(n,at);
    b.copy(raw,at+4);
    buffers.push(b);
  }
  batches.push({raw,buffers});
}
meta.corpus=hash(Buffer.concat(batches.map(x=>x.raw)));
const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'last-sweep-'));
const tool=(cmd,args,input)=>execFileSync(cmd,args,{cwd,input,timeout:30000});
const read=f=>fs.readFileSync(path.join(cwd,f));
const variants=['forward','last-use'],jobs=[];
const audit=['source,bytes,row,output,spent,limit_count,record_sha256'];
const timings=['round,source,bytes,mode,order,variant,calls,elapsed_ns,checksum'];
function build(name,text,wire,i) {
  const variant=variants[i],program=name+variant;
  const obj=[compileForwardText,compileLastUseText][i](text,wire,'linux-x64');
  assert.equal(hash(obj),pinned[name][variant]);
  meta[name][variant]=hash(obj);
  tool('as',['--64','-o','ref.o'],require('../form-reference')(text,true,true,true,true,true,i===1));
  assert.match(String(tool('readelf',['-r','ref.o'])),/There are no relocations/);
  tool('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
  const code=read('ref.bin');
  validate(obj,code);
  fs.writeFileSync(path.join(cwd,'program.o'),obj);
  tool('cc',['host.o','probe.o','program.o','-Wl,-z,noexecstack,--fatal-warnings','-o',program]);
  linked(read(program),String(tool('nm',['-S',program])),String(tool('objdump',['-h',program])),code);
}
function qualify(name,text) {
  const [src,units]=JSON.parse(text),wire=m.lower(text),at=src.lastIndexOf('return');
  assert.equal(hash(text),pinned[name].source);
  meta[name]={source:hash(text),oracle:0,limits:0,native:0};
  for (let i=0;i<2;i++) build(name,text,wire,i);
  for (const {raw,buffers} of batches) {
    const cuts=Buffer.alloc(36*16*4),expected=[],answers=[];
    for (const [index,b] of buffers.entries()) {
      const evaluate=m.prepare(text,wire,require('../form-input').encode(b));
      const result=evaluate(),end=result.spent,start=end-Buffer.byteLength(result.value);
      const n=b.length;
      const value=name==='meter'?'charge='+(Math.ceil(n/2)*(b[0]||0)+Math.floor(n/2)*(b[1]||0)):
        'hits='+b.reduce((a,v)=>a+Number(v>127),0);
      assert.equal(result.value,value);
      answers.push(result);
      const budgets=[0,1,2,8,11,12,15,24,28,36,start-1,start,start+1,end-1,end,10000];
      const records=[];
      let limits=0;
      for (const [j,fuel] of budgets.entries()) {
        cuts.writeUInt32LE(fuel,4*(16*index+j));
        const padded=fuel===10000?src:src.slice(0,at)+
          'fn pad(v:Bool,i:Int)->Bool{return v} return if repeat('+(9996-fuel)+
          ',true,pad){'+src.slice(at+6)+'}else{""}';
        let oracle;
        try { oracle={value:run(padded,b,units)}; }
        catch (e) { assert.equal(e.detail?.code,'Limit');oracle={fault:'Limit'};limits++; }
        meta[name].oracle++;
        assert.deepEqual(oracle,fuel<end?{fault:'Limit'}:{value});
        const answer=evaluate(fuel);
        assert.deepEqual(answer,{...oracle,spent:fuel<end?Math.min(fuel,start):end});
        records.push(require('../form-text').encode(answer));
      }
      meta[name].limits+=limits;
      const row=Buffer.concat(records);
      audit.push([name,n,index%12,value,end,limits,hash(row)].join(','));
      expected.push(row);
    }
    for (const variant of variants) {
      assert.deepEqual(tool('./'+name+variant,['check'],Buffer.concat([raw,cuts])),Buffer.concat(expected));
      meta[name].native+=buffers.length*16;
    }
    for (let group=0;group<3;group++) for (const mode of [0,1]) {
      const n=buffers[group*12].length;
      const checksum=answers.slice(group*12,group*12+12).reduce((acc,{value,spent})=>
        acc+spent+value.length+(mode?Buffer.from(value).reduce((x,y)=>x+y,0):value.charCodeAt(0)),0);
      jobs.push({name,n,mode,raw,group,checksum});
    }
  }
}
try {
  meta.tools=['cc','as','ld','objdump'].map(c=>String(tool(c,['--version'])).split('\n')[0]);
  tool('cc',['-O3','-std=c11','-Wall','-Werror','-DSINGLE_IMPL','-c',file('stats-bench/host.c'),'-o','host.o']);
  tool('as',['--64','--defsym','INPUT_FRAME=1','--defsym','TEXT_RESULT=1','-o','probe.o',file('form-probe.s')]);
  qualify('meter',meter);
  qualify('scan',scan);
  console.log(meta);
  const records=audit.join('\n')+'\n';
  if (empty) {
    assert.equal(fs.readFileSync('checks.csv','utf8'),records);
    const original=JSON.parse(fs.readFileSync('sweep.json','utf8'));
    assert.deepEqual({...meta,rounds:original.rounds},original);
  } else fs.writeFileSync('checks.csv',records);
  fs.writeFileSync(prefix+'.json',JSON.stringify(meta,null,2)+'\n');
  if (!process.argv.includes('--check')) {
    for (let round=1;round<=rounds;round++) {
      for (const {name,n,mode,group,raw,checksum} of shuffle(jobs)) {
        if (empty && n!==0) continue;
        const repeats=empty?12000:Math.ceil(28000/(10+n+12*mode));
        const [a,b]=shuffle(variants.slice());
        for (const [order,variant] of [a,b,b,a].entries()) {
          const [elapsed,sum]=String(tool('./'+name+variant,['0',group,mode,repeats].map(String),raw))
            .trim().split(' ').map(Number);
          assert.equal(sum,checksum);
          timings.push([round,name,n,mode?'full':'prepared',order,variant,12*repeats,elapsed,sum].join(','));
        }
      }
      console.log('round',round);
    }
    fs.writeFileSync(prefix+'.csv',timings.join('\n')+'\n');
  }
} finally { fs.rmSync(cwd,{recursive:true,force:true}); }
