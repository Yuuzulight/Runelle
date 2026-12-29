'use strict';
// Trace only the fixed statistics program. No generated instrumentation.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const {full}=require('../form-text-cases');
const {ascii,bounds,statistics}=require('../form-module-cases');
const m=require('../form-ir').moduleText;
const {validate,linked}=require('../form-object-check');
const cwd=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'trace-'));
const tool=(cmd,args,input)=>execFileSync(cmd,args,{input,cwd,timeout:20000});
const at=f=>path.join(cwd,f),read=f=>fs.readFileSync(at(f));
const vg=process.env.VALGRIND||'valgrind';
const version=String(tool(vg,['--version'])).trim();
try {
  const direct=process.argv.includes('--direct');
  const w=m.lower(full),compiler=require('../form-native');
  const obj=(direct?compiler.compileDirectText:compiler.compileText)(full,w,'linux-x64');
  tool('as',['--64','-o','ref.o'],require('../form-reference')(full,true,direct));
  tool('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
  const code=read('ref.bin');
  validate(obj,code);
  fs.writeFileSync(at('program.o'),obj);
  tool('as',['--64','--defsym','INPUT_FRAME=1','--defsym','TEXT_RESULT=1','-o','probe.o',
    path.join(__dirname,'../form-probe.s')]);
  tool('cc',['-static','-O2','-no-pie','-o','host','program.o','probe.o','-x','c','-'],`
#include "${path.join(__dirname,'../stats-bench/common.h')}"
unsigned char text_copy[64];
extern Result probe(uint32_t,Frame);
int main(void) {
    Frame f;
    if (fread(&f,264,1,stdin)!=1 || f.version!=1 || f.n>256) abort();
    for(unsigned i=f.n;i<256;i++) if(f.b[i]) abort();
    Result r=probe(10000,f);
    return fwrite(&r,16,1,stdout)!=1 || fwrite(text_copy,64,1,stdout)!=1;
}`);
  const symbols=String(tool('nm',['-S','host']));
  linked(read('host'),symbols,String(tool('objdump',['-h','host'])),code);
  const base=parseInt(symbols.match(/^([0-9a-f]+) \w+ T execute$/m)[1],16);
  const names=['inRange','isDigit','readNext','digit','value','plus','combine','collect','block',
    'finish','scan','format','report','summary','root'];
  const funcs=new Map(Array.from(String(tool('nm',['ref.o'])).matchAll(/^(\w+) t F(\d+)$/gm),
    x=>[parseInt(x[1],16),names[Number(x[2])]]));
  assert.equal(funcs.size,names.length);
  const table=new Map();
  let fn='entry';
  for (const [,pc,ins] of String(tool('objdump',['-d','--no-show-raw-insn','-Mintel','ref.o']))
    .matchAll(/^\s*([0-9a-f]+):\s+(.+)$/gm)) {
    const offset=parseInt(pc,16);
    fn=funcs.get(offset)||fn;
    table.set(offset,{fn,ins:ins.replace(/\s+/g,' ')});
  }
  const rows=['fixture,routine,instructions,calls,branches,fuelChecks,stackVectorLoads,stackVectorStores,bytesRead,pushLaneTests,argumentVectorLoads,argumentWordLoads,registerCopies,shuffles'];
  for (const [key,b] of [['empty',Buffer.alloc(0)],['binary',Buffer.from(Array.from({length:256},(_,i)=>i))],
    ['digits',Buffer.alloc(256,57)]]) {
    const frame=require('../form-input').encode(b);
    const answer=m.prepare(full,w,frame)();
    assert.equal(answer.value,require('../../../runelle/pure').run(statistics,b,[ascii,bounds]));
    const expected=require('../form-text').encode(answer);
    assert.deepEqual(tool('./host',[],frame),expected);
    assert.deepEqual(tool(vg,['--tool=lackey','--trace-mem=yes','--log-file=log','./host'],frame),expected);
    const stats=new Map();
    for (const [,pc] of read('log').toString().matchAll(/^I\s+([a-f0-9]+),/gm)) {
      const offset=parseInt(pc,16)-base;
      if (offset<0 || offset>=code.length) continue;
      const {fn,ins}=table.get(offset);
      if (!stats.has(fn)) stats.set(fn,Array(12).fill(0));
      const c=stats.get(fn);
      c[0]++;
      if (funcs.has(offset)) c[1]++;
      if (/^j/.test(ins)) c[2]++;
      if (ins==='cmp r10d,edi') c[3]++;
      if (/^movdqa xmm.*\[r(sp|bp)/.test(ins)) c[4]++;
      if (/^movdqa XMMWORD PTR \[rsp/.test(ins)) c[5]++;
      if (/^movzx eax,BYTE PTR \[r12\+rax/.test(ins)) c[6]++;
      if (fn==='readNext' && /^cmp eax,0x[0-9a-f]$/.test(ins)) c[7]++;
      if (/^movdqa xmm.*\[rbp/.test(ins)) c[8]++;
      if (/^movd xmm.*\[rbp/.test(ins)) c[9]++;
      if (/^movdqa xmm\d+,xmm/.test(ins)) c[10]++;
      if (/^pshufd /.test(ins)) c[11]++;
    }
    const total=Array(12).fill(0);
    for (const [f,row] of stats) {
      rows.push([key,f,...row].join(','));
      row.forEach((v,i)=>total[i]+=v);
    }
    assert.equal(total[3],answer.spent-Buffer.byteLength(answer.value));
    assert.equal(total[6],b.length);
    rows.push([key,'total',...total].join(','));
  }
  console.log(version,code.length);
  // Keep the original #185 CSVs reproducible unless the extended
  // argument-load counters are explicitly requested.
  const extended=process.argv.includes('--loads');
  const csv=extended?rows:rows.map(row=>row.split(',').slice(0,10).join(','));
  const name=(direct?'direct-':'')+(extended?'loads-':'')+'trace.csv';
  fs.writeFileSync(name,csv.join('\n')+'\n');
} finally { fs.rmSync(cwd,{recursive:true,force:true}); }
