'use strict';
// Build-only, from a trusted checkout. No binary input, tool options,
// output path or execution facility.
const fs=require('node:fs');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {compileMatchSource,compileLocalSource,compileAllocatedSource,compileFourSource,compileWidePairSource,compileSource,compilePairSource}=require('./source');
const {command}=require('./source-command');
const {lower}=require('../../scalar');
const {fromScalarIR}=require('../../../ir/schema');
const {optimizeModule}=require('../../../ir/optimizer');
const {assembly}=require('./linux-assembly');
const {validate}=require('./linux-object-check');
const {expectedImage,exact}=require('./image-check');

const script=`
ENTRY(_start)
PHDRS { code PT_LOAD FLAGS(5); stack PT_GNU_STACK FLAGS(6); }
SECTIONS {
 .text 0x401000 : { host.o(.text) slots.o(.text) } :code =0x90909090
 /DISCARD/ : { *(.note.GNU-stack) }
}
`;

function driver() {
  const bytes=fs.readFileSync(join(__dirname,'../bridge/snapshot-probe.S'));
  if(createHash('sha256').update(bytes).digest('hex')!==
    'fae9f20db4f018853687b1519345e4b7e1702c3ed8df9e67a2b216b8f5740396')
    throw Error('Unrecognized static driver');
  const host=bytes.toString('ascii').split('.size _start,.-_start')[0].replaceAll('TRACE','0');
  return host+`.size _start,.-_start
.Lentry:
    mov edi,10000
    jmp runelle_slots
.section .note.GNU-stack,"",@progbits
`;
}

function buildMatchImage(source,target,optimize=false) {
  if(arguments.length>3)throw Error('Invalid compiler options');
  return link(compileMatchSource(source,target,optimize),source,optimize,true,'lowerMatch');
}
function buildLocalImage(source,target,optimize=false) {
  if(arguments.length>3)throw Error('Invalid compiler options');
  return link(compileLocalSource(source,target,optimize),source,optimize,true,'lowerLocal');
}
function buildAllocatedImage(source,target,optimize=false) {
  if(arguments.length>3)throw Error('Invalid compiler options');
  return link(compileAllocatedSource(source,target,optimize),source,optimize,true);
}
function buildFourImage(source,target,optimize=false) {
  if(arguments.length>3)throw Error('Invalid compiler options');
  return link(compileFourSource(source,target,optimize),source,optimize,true);
}
function buildWidePairImage(source,target,optimize=false) {
  if(arguments.length>3)throw Error('Invalid compiler options');
  return link(compileWidePairSource(source,target,optimize),source,optimize,true);
}
function buildImage(source,target,optimize=false) {
  if(arguments.length>3)throw Error('Invalid compiler options');
  return link(compileSource(source,target,optimize),source,optimize);
}
function buildPairImage(source,target,optimize=false) {
  if(arguments.length>3)throw Error('Invalid compiler options');
  return link(compilePairSource(source,target,optimize),source,optimize);
}
function link({object,type},source,optimize,wide=false,data=null) {
  // Reparse independently of the slot planner. No user identifiers or
  // source strings enter the assembler. All operands are checked numbers.
  const original=data?require('./local-form')[data](source):fromScalarIR(lower(source));
  const mod=optimize?optimizeModule(original).module:original;
  if(type!==original.functions[original.entry].returnType)throw Error('Return type mismatch');
  const reference=assembly(mod,true);
  if(wide) require('./wide-stack').checkStack(reference,mod);
  const host=driver();
  const cwd=fs.mkdtempSync('/tmp/runelle-typed-image-');
  const read=name=>fs.readFileSync(join(cwd,name));
  const write=(name,bytes)=>fs.writeFileSync(join(cwd,name),bytes,{mode:0o600,flag:'wx'});
  const run=(name,args,input)=>execFileSync('/usr/bin/'+name,args,{
    cwd,env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},timeout:10000,killSignal:'SIGKILL',
    maxBuffer:262144,stdio:['pipe','pipe','pipe'],input});
  try {
    for(const [tool,banner] of [['as','assembler'],['ld','ld'],['readelf','readelf'],['objcopy','objcopy']]){
      if(!run(tool,['--version']).toString().startsWith('GNU '+banner+' '))
        throw Error('Unsupported Linux toolchain');
    }
    run('as',['--64','--fatal-warnings','-o','reference.o'],reference);
    if(run('readelf',['-r','reference.o']).toString().trim()!=='There are no relocations in this file.')
      throw Error('Unexpected reference relocation');
    run('objcopy',['-O','binary','-j','.text','reference.o','reference.bin']);
    const code=read('reference.bin');
    validate(object,code);
    const expected=expectedImage(code);
    write('slots.o',object);
    write('layout.ld',script);
    run('as',['--64','--fatal-warnings','-o','host.o'],host);
    run('ld',['-m','elf_x86_64','-s','-static','-nostdlib','-z','noexecstack','-z',
      'max-page-size=0x1000','--build-id=none','--fatal-warnings','-T','layout.ld',
      '-o','result','host.o','slots.o']);
    const image=read('result');
    exact(image,expected);
    return {image,type};
  } catch(e) {
    if(e.code==='ENOENT'||e.code==='EACCES')throw Error('Missing Linux toolchain');
    if(e.status!==undefined)throw Error('Static toolchain failed');
    if(e.code==='ERR_ASSERTION')throw Error('Object mismatch');
    throw e;
  } finally {fs.rmSync(cwd,{recursive:true,force:true});}
}
if(require.main===module) {
  const args=process.argv.slice(2);
  const pair=args[1]==='--two-repeats';
  const wide=args[1]==='--wide-pairs';
  const four=args[1]==='--four-sites';
  const match=args[1]==='--local-match';
  const local=args[1]==='--local-forms';
  const allocated=args[1]==='--allocated';
  if(match||local||allocated||four||wide||pair)args.splice(1,1);
  const build=match?buildMatchImage:local?buildLocalImage:allocated?buildAllocatedImage:four?buildFourImage:wide?buildWidePairImage:pair?buildPairImage:buildImage;
  command('image.js',(...inputs)=>build(...inputs).image,args);
}
module.exports={buildMatchImage,buildLocalImage,buildAllocatedImage,buildFourImage,buildWidePairImage,buildImage,buildPairImage};
