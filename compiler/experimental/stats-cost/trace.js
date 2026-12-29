'use strict';
// Trace only fixed trusted programs. No generated instrumentation.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const meter=process.argv.includes('--meter');
const scan=process.argv.includes('--scan');
assert(!(scan&&meter));
const full=scan?require('../form-last-use-cases').scan:meter?require('../form-forward-cases').meter:require('../form-text-cases').full;
const [source,units]=JSON.parse(full);
const m=require('../form-ir').moduleText;
const {validate,linked}=require('../form-object-check');
const cwd=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'trace-'));
const tool=(cmd,args,input)=>execFileSync(cmd,args,{input,cwd,timeout:20000});
const at=f=>path.join(cwd,f),read=f=>fs.readFileSync(at(f));
const vg=process.env.VALGRIND||'valgrind';
const version=String(tool(vg,['--version'])).trim();
try {
  const lastUse=process.argv.includes('--last-use');
  const forward=lastUse||process.argv.includes('--forward');
  const generation=forward||process.argv.includes('--generation');
  const borrow=generation||process.argv.includes('--borrow');
  const direct=borrow||process.argv.includes('--direct');
  const w=m.lower(full),compiler=require('../form-native');
  const obj=(lastUse?compiler.compileLastUseText:forward?compiler.compileForwardText:generation?compiler.compileGenerationText:borrow?compiler.compileBorrowText:direct?compiler.compileDirectText:compiler.compileText)(full,w,'linux-x64');
  tool('as',['--64','-o','ref.o'],require('../form-reference')(full,true,direct,borrow,generation,forward,lastUse));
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
  const names=scan?['above','observe','render','root']:meter?['period','update','tick','display','price','root']:['inRange','isDigit','readNext','digit','value','plus','combine','collect','block',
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
  const rows=['fixture,routine,instructions,calls,branches,fuelChecks,stackVectorLoads,stackVectorStores,bytesRead,pushLaneTests'];
  for (const [key,b] of [['empty',Buffer.alloc(0)],['binary',Buffer.from(Array.from({length:256},(_,i)=>i))],
    ['digits',Buffer.alloc(256,57)]]) {
    const frame=require('../form-input').encode(b);
    const answer=m.prepare(full,w,frame)();
    assert.equal(answer.value,require('../../../runelle/pure').run(source,b,units));
    const expected=require('../form-text').encode(answer);
    assert.deepEqual(tool('./host',[],frame),expected);
    assert.deepEqual(tool(vg,['--tool=lackey','--trace-mem=yes','--log-file=log','./host'],frame),expected);
    const stats=new Map();
    for (const [,pc] of read('log').toString().matchAll(/^I\s+([a-f0-9]+),/gm)) {
      const offset=parseInt(pc,16)-base;
      if (offset<0 || offset>=code.length) continue;
      const {fn,ins}=table.get(offset);
      if (!stats.has(fn)) stats.set(fn,Array(8).fill(0));
      const c=stats.get(fn);
      c[0]++;
      if (funcs.has(offset)) c[1]++;
      if (/^j/.test(ins)) c[2]++;
      if (ins==='cmp r10d,edi') c[3]++;
      if (/^movdqa xmm.*\[r(sp|bp)/.test(ins)) c[4]++;
      if (/^movdqa XMMWORD PTR \[rsp/.test(ins)) c[5]++;
      if (/^movzx eax,BYTE PTR \[r12\+rax/.test(ins)) c[6]++;
      if (fn==='readNext' && /^cmp eax,0x[0-9a-f]$/.test(ins)) c[7]++;
    }
    const total=Array(8).fill(0);
    for (const [f,row] of stats) {
      rows.push([key,f,...row].join(','));
      row.forEach((v,i)=>total[i]+=v);
    }
    assert.equal(total[3],answer.spent-Buffer.byteLength(answer.value));
    assert.equal(total[6],meter?Math.min(2,b.length):b.length);
    rows.push([key,'total',...total].join(','));
  }
  console.log(version,code.length);
  const file=lastUse?'last-use-trace.csv':forward?'forward-trace.csv':generation?'generation-trace.csv':borrow?'borrow-trace.csv':direct?'direct-trace.csv':'trace.csv';
  fs.writeFileSync((scan?'scan-':meter?'meter-':'')+file,rows.join('\n')+'\n');
} finally { fs.rmSync(cwd,{recursive:true,force:true}); }
