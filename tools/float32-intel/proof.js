'use strict';
// Closed synthetic fixtures only. No external paths, images or compiler options.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const {object}=require('./macho');
const {checkObject,checkLinked}=require('./darwin-check');
const {canary,guardText,resolveGuard,hash}=require('./guard');
const win=require('../float32-win-direct/emit');
const {assembly}=require('../float32-win-direct/oracle');
const offline=process.argv[2]==='--offline';
assert.deepEqual(process.argv.slice(2),[offline?'--offline':'--intel']);
assert.equal(process.cwd(),__dirname);
assert.equal(process.platform+'-'+process.arch,offline?'linux-x64':'darwin-x64');
const fixtures=require('../float32-win-direct/cases');
const host=fs.readFileSync('host.c','utf8');
const cwd=fs.mkdtempSync(join(require('node:os').tmpdir(),'intel-tree-'));
const options={cwd,env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},timeout:30000};
const read=f=>fs.readFileSync(join(cwd,f));
const write=(f,b)=>fs.writeFileSync(join(cwd,f),b);
const run=(file,...args)=>execFileSync('/usr/bin/'+file,args,options);

function prepare(f) {
  const coff=win.object(f.source,f.inputs);
  const {source,faultLines}=assembly(f);
  const body=coff.subarray(140,140+coff.readUInt32LE(36));
  // All branches and row loads are PC-relative within this complete body.
  // Only EDI -> ECX differs. No COFF relocations apply to this section.
  assert.equal(coff.readUInt32LE(44),0);
  assert.equal(coff.readUInt16LE(52),0);
  const text=Buffer.concat([Buffer.from([0x89,0xf9]),body]);
  const bytes=object(text);
  checkObject(bytes,text);
  assert.deepEqual(bytes,object(text));
  if (offline) {
    const gas=source.replace('.text\n','.text\nmovl %edi,%ecx\n');
    execFileSync('/usr/bin/as',['--64','--fatal-warnings','-o','ref.o'],{...options,input:gas});
    run('objcopy','-j','.text','-O','binary','ref.o','ref.bin');
    assert.deepEqual(read('ref.bin'),text);
  }
  const expected=Buffer.alloc(272*8);
  for(let i=0;i<272;i++) {
    let [value,line]=f.results[i]??[-65,0];
    if(value===-3) {
      assert.equal(faultLines.filter(x=>x===line).length,1);
      value=-3-faultLines.indexOf(line);
    }
    expected.writeBigInt64LE(BigInt(value),8*i);
  }
  return {bytes,text,expected,winPin:[hash(coff),hash(source),hash(expected)]};
}

function replay(all) {
  const sys=k=>execFileSync('/usr/sbin/sysctl',['-in',k]).toString().trim();
  assert.equal(sys('machdep.cpu.vendor'),'GenuineIntel');
  assert(['','0'].includes(sys('sysctl.proc_translated')));
  const clang=(...args)=>run('xcrun','--sdk','macosx','clang','-arch','x86_64',
    '-mmacosx-version-min=11.0',...args);
  write('host.c',host);
  write('guard.s',canary());
  clang('-O0','-Wall','-Werror','-ffp-model=strict','-c','host.c','-o','host.o');
  const caller=read('host.o');
  clang('-c','guard.s','-o','guard.o');
  const guard=read('guard.o'), probe=guardText(guard,false);
  const images=new Set();
  for(const [i,{bytes,text,expected}] of all.entries()) {
    write('slots.o',bytes);
    function link() {
      for(const [file,b] of [['guard.o',guard],['host.o',caller],['slots.o',bytes]])
        assert.deepEqual(read(file),b);
      clang('host.o','guard.o','slots.o','-Wl,-no_uuid','-o','program');
      run('codesign','--force','--sign','-','--timestamp=none','program');
      run('codesign','--verify','--strict','program');
      return read('program');
    }
    const image=link();
    assert.deepEqual(image,link());
    assert.equal(run('lipo','-archs','program').toString().trim(),'x86_64');
    const symbols=run('nm','-g','program').toString().split('\n');
    function address(name) {
      const hits=symbols.filter(s=>s.endsWith(' T '+name));
      assert.equal(hits.length,1);
      return BigInt('0x'+hits[0].split(' ')[0]);
    }
    const entry=address('_runelle_slots'),g=address('_guard');
    checkLinked(image,entry,text);
    checkLinked(image,g,resolveGuard(probe,false,g,entry));
    assert.deepEqual(read('program'),image);
    const actual=execFileSync(join(cwd,'program'),[],options);
    assert.deepEqual(actual,expected,'tree '+i);
    images.add(hash(image));
    console.log(i,hash(bytes),hash(image),hash(actual));
  }
  assert.equal(images.size,138);
  console.log('PASS 138 Intel images, 5195 valid rows, 32341 invalid indices, 37536 MXCSR and register checks');
}

try {
  if(offline) {
    assert.equal(hash(fs.readFileSync('/usr/bin/as')),'07dd8551ea0aa065975e4dddb8e1bb7dc308d12d54eca22c3858db79467c7cb9');
    assert.equal(hash(fs.readFileSync('/usr/bin/objcopy')),'403f90bbd5d26c8ab9a2ad51f56255b812e8858a83aa8740ee71791071ddb580');
  }
  const all=fixtures.map(prepare);
  assert.equal(new Set(all.map(f=>hash(f.bytes))).size,138);
  const winHost=fs.readFileSync('../float32-win-direct/host.c');
  assert.equal(hash(JSON.stringify([hash(winHost),all.map(f=>f.winPin)])),
    '2069c708718941da1cda69b9063901a06494375451410a37eecb52813f128707');
  const pin=hash(JSON.stringify([hash(host),hash(canary()),all.map(f=>[hash(f.bytes),hash(f.expected)])]));
  console.log('138 checked Mach-O objects and expected outputs',pin);
  assert.equal(pin,'8a90baf159fd07dfae62b2d0fefcf02d80295fa268d9ddabf72f36334f63d3d0');
  const {bytes,text}=all[0];
  for(let i=0;i<bytes.length;i++) {
    const bad=Buffer.from(bytes);
    bad[i]^=1;
    assert.throws(()=>checkObject(bad,text));
  }
  if(!offline) replay(all);
} finally { fs.rmSync(cwd,{recursive:true,force:true}); }
