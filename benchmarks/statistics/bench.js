'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path'), os=require('node:os');
const {execFileSync}=require('node:child_process');
const hash=b=>require('node:crypto').createHash('sha256').update(b).digest('hex');
const load=name=>require('../../compiler/experimental/form-'+name);
const baseline=name=>require('../../../baseline/compiler/experimental/form-'+name);
const candidate=name=>require('../../../candidate/compiler/experimental/form-'+name);
const build=()=>{
  const {full}=baseline('text-cases');
  return baseline('win64').compileFusedStatistics(full,baseline('ir').moduleText.lower(full),'windows-x64');
};
function generate(c){
  const {texts,invalidTexts,textRecord,checkText,checkTemplate}=load('win64-text');
  const {encode}=load('input'),{moduleText}=load('ir');
  const hot=texts.filter(f=>!f.values);
  assert.equal(hot.length,15);
  assert.equal(hot[0].input.length,0);
  assert.deepEqual(hot[12].input,Buffer.alloc(256,57));
  assert.deepEqual(hot[13].input,Buffer.alloc(256));
  assert.equal(hot[10].input.length,256);
  checkTemplate(hot[0],c);
  const rows=[];
  function add(f,b){
    const row=Buffer.alloc(512);
    row.writeBigUInt64LE(b);
    row.set(f.invalidFrame??encode(f.input),8);
    textRecord(f,Number(BigInt.asUintN(32,b))).copy(row,272);
    rows.push(row);
  }
  for(const f of hot)add(f,10000n);
  for(const f of hot.concat(invalidTexts)){
    const s=f.source,w=moduleText.lower(s),model=moduleText.prepare(s,w,encode(f.input));
    for(const b of f.batch){
      add(f,b);
      checkText(f,rows.at(-1).subarray(272),Number(BigInt.asUintN(32,b)),model);
    }
  }
  const direct=rows.length;
  // Independent formatter calls at the same ABI, including signed extrema.
  for(const args of [[-2147483648,0,2147483647],[0,-1,10],[-99,999,-1000]]){
    const value='bytes='+args[0]+' digits='+args[1]+' digitSum='+args[2];
    const spent=20+value.length;
    for(const tag of [0,1,2,3])for(const fuel of [10,19,20,spent-1,spent,10000]){
      const r=Buffer.alloc(512,255);
      r.writeBigUInt64LE(BigInt(fuel));
      args.forEach((x,i)=>r.writeInt32LE(x,416+i*4));
      r.writeUInt32LE(tag*65536+10,428);
      const want=tag?{fault:['','Overflow','Division','Limit'][tag],spent:10}:
        fuel<spent?{fault:'Limit',spent:Math.min(fuel,20)}:{value,spent};
      load('text').encode(want).copy(r,432);
      rows.push(r);
    }
  }
  const bin=Buffer.concat(rows);
  assert.equal(hash(bin),'57cda0d77584f4011aa6ad64f3a6b32dc1ccf0b343ffe5dc100967cd01d90917');
  fs.writeFileSync('cases.bin',bin);
  fs.writeFileSync('cases.h','#define HOT '+hot.length+'\n#define DIRECT '+direct+
    '\n#define ROWS '+rows.length+'\nstatic const B pattern[65]={'+[...c.template]+'};\n');
  console.log('cases',rows.length,'sha256',hash(bin),'sizes',hot.map(f=>f.input.length).join(','));
}
const read=n=>fs.readFileSync(n);
function timed(label,action){
  const start=performance.now(),result=action();
  console.log(label,'ms',(performance.now()-start).toFixed(3));
  return result;
}
const exec=(file,args=[])=>execFileSync(file,args,{encoding:'utf8',timeout:90000,windowsHide:true});
function run(){
  assert.equal(process.platform,'win32');
  assert.equal(process.arch,'x64');
  const c=timed('Runelle load + lower + emit',build);
  const {objectText,masmText,linked}=load('win64-proof');
  const {texts,textReference}=load('win64-text');
  const codes=[objectText(c.object),objectText(c.foldObject,true)];
  assert.equal(hash(c.object),'5e8011754a0d18ab60f96b2525fbfa369a2eb661db25f9acfcc2a601f7783875');
  assert.equal(hash(c.foldObject),'ef5d2f491878086a07ab050490c44345bdfd29dd64c61846362952ed61a86335');
  const s=candidate('text-cases').full;
  assert.equal(s,load('text-cases').full);
  const fused=timed('word load + lower + emit',()=>candidate('win64').compileWordStatistics(
    s,candidate('ir').moduleText.lower(s),'windows-x64'));
  assert.deepEqual(fused.foldObject,c.foldObject);
  assert.deepEqual(fused.template,c.template);
  assert.equal(hash(fused.object),'ac477a3bf6895ff5889f4000265c9711446d415866e8ac2d08fb3fa6ab7cc66e');
  const fast=objectText(fused.object);
  assert.deepEqual(fast.subarray(58),codes[0].subarray(34));
  const firstReference=f=>baseline('win64-scan').scanReference({...f,fused:true});
  generate(c);
  for(const [i,ref] of [firstReference,textReference].entries()){
    fs.writeFileSync('proof.asm',ref(texts[0]));
    exec('ml64.exe',['/nologo','/c','/Foproof.obj','proof.asm']);
    assert.deepEqual(masmText(read('proof.obj')),codes[i]);
  }
  fs.writeFileSync('proof.asm',candidate('win64-scan').scanReference({...texts[0],fused:true,words:true}));
  exec('ml64.exe',['/nologo','/c','/Foproof.obj','proof.asm']);
  assert.deepEqual(masmText(read('proof.obj')),fast);
  // Same process, same formatter. Rename only the eight symbol bytes,
  // never the instructions, to link both independently verified objects.
  const alias=Buffer.from(fused.object);
  alias.write('fuseleaf',60+fast.length,'ascii');
  assert.deepEqual(alias.subarray(60,60+fast.length),fast);
  fs.writeFileSync('fast.obj',alias);
  fs.writeFileSync('leaf.obj',c.object);
  fs.writeFileSync('fold.obj',c.foldObject);
  const file=n=>path.join(__dirname,n);
  const cl=['/nologo','/O2','/std:c11','/TC','/c','/I.','/D_CRT_SECURE_NO_WARNINGS'];
  timed('C object',()=>exec('cl.exe',[...cl,file('control.c'),'/Foc.obj']));
  timed('Rust object',()=>exec('rustc.exe',['--crate-type=lib','--emit=obj','-C','panic=abort','-O',file('control.rs'),'-o','r.obj']));
  require('./word-controls')();
  timed('C word object',()=>exec('cl.exe',[...cl,'/I'+__dirname,'cword.c','/Focword.obj']));
  timed('Rust word object',()=>exec('rustc.exe',['--crate-type=lib','--emit=obj','-C','panic=abort','-O','rword.rs','-o','rword.obj']));
  timed('common driver',()=>exec('cl.exe',[...cl,file('driver.c'),'/Fodriver.obj']));
  timed('combined link',()=>exec('link.exe',['/nologo','/incremental:no','/map:bench.map','/out:bench.exe',
    'driver.obj','fast.obj','leaf.obj','fold.obj','c.obj','r.obj','cword.obj','rword.obj','kernel32.lib']));
  const pe=read('bench.exe'),map=read('bench.map').toString('utf8');
  const [a,b]=codes.map((code,i)=>linked(pe,map,code,!!i));
  assert(a+codes[0].length<=b||b+codes[1].length<=a);
  const renamed=map.replace(/\bformleaf\b/g,'original').replace(/\bfuseleaf\b/g,'formleaf');
  const pos=linked(pe,renamed,fast);
  for(const [i,p] of [a,b].entries())assert(pos+fast.length<=p||p+codes[i].length<=pos);
  console.log('ML64 + linked PE matched at',a,b,pos,'sha256',hash(pe));
  const exe=path.resolve('bench.exe');
  timed('first common process launch and exit',()=>exec(exe,['startup']));
  if(report(exec(exe),6))report(exec(exe,['confirm']),12);
}
function report(log,n){
  assert(log.includes('padding checks 3158016'));
  assert(log.includes('guarded checks 50892'));
  assert(log.includes('checked '+(n*4718592)+' timed records'));
  console.log('trials',n);
  console.log(log);
  const median=xs=>{assert.equal(xs.length,n);xs.sort((a,b)=>a-b);return (xs[n/2-1]+xs[n/2])/2;};
  let material=false;
  for(const mode of ['full','scan','format','empty','zeros256','nines256','mixed256','one','fifteen','sixteen','thirtyfive','fullEmpty','full35','fullMixed256','fullNines256']){
    const rows=log.split(/\r?\n/).filter(s=>s.startsWith('ns ')&&s.split(' ')[2]===mode)
      .map(s=>s.split(' ').slice(3).map(Number));
    assert(rows.every(r=>r.length===6&&r.every(x=>x>0&&Number.isFinite(x))));
    const medians=[0,1,2,3,4,5].map(i=>median(rows.map(r=>r[i])));
    const gaps=[1,2,3,4,5].map(i=>median(rows.map(r=>r[0]-r[i])));
    console.log('median ns 210 209 C Rust Cword Rustword',mode,...medians,'paired deltas',...gaps);
    // Symmetric gate: the full corpus only. Either #210 or an optimized
    // control must lead by >5% and win at least five of six matched trials.
    if(mode==='full')for(const i of [4,5]){
      const a=medians[0],b=medians[i];
      const wins=rows.filter(r=>a<b?r[0]<r[i]:r[i]<r[0]).length;
      console.log('full faster index',a<b?0:i,'against',a<b?i:0,'wins',wins,'of',n);
      if(Math.min(a,b)<0.95*Math.max(a,b)&&wins*6>=5*n)material=true;
    }
  }
  return material;
}
if(require.main===module){
  const old=process.cwd(),dir=fs.mkdtempSync(path.join(os.tmpdir(),'stats-'));
  try{process.chdir(dir);run();}
  finally{process.chdir(old);fs.rmSync(dir,{recursive:true,force:true});}
}
module.exports={build,generate};
