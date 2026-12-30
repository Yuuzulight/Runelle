'use strict';

// Trusted source checkout only. No input path, tool selection, object,
// executable, linker argument or source text is passed to a child.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { moduleText } = require('./form-ir');
const { compileText } = require('./form-native');
const reference = require('./form-reference');
const { validate, linked } = require('./form-object-check');
const frame = require('./form-input');
const text = require('./form-text');
const fuel = 10000;
const script = `
ENTRY(_start)
PHDRS {
  code PT_LOAD FLAGS(5);
  result PT_LOAD FLAGS(6);
  stack PT_GNU_STACK FLAGS(6);
}
SECTIONS {
  .text 0x401000 : { *(.text) } :code =0x90909090
  .bss 0x405000 : { *(.bss) } :result
  /DISCARD/ : { *(.note.GNU-stack) }
}
`;

function check(ok) {
  if (!ok) throw Error('NativeVerification');
}
function pin(bytes, digest) {
  check(createHash('sha256').update(bytes).digest('hex') === digest);
}

function prepare(sources, input) {
  // These checkout files have independent fixed digests.
  const { statistics, ascii, bounds, pack } = require('./form-module-cases');
  if (!Array.isArray(sources) || sources.length !== 3 ||
      ![statistics, ascii, bounds].every((s,i) => typeof sources[i] === 'string' &&
        s === sources[i].replace(/\r\n/g, '\n'))) throw Error('UnsupportedStatisticsSource');
  const source = pack(statistics, ascii, bounds);
  const owned = Buffer.from(frame.encode(input));
  frame.decode(owned);
  const wire = moduleText.lower(source);
  const object = compileText(source,wire,'linux-x64');
  pin(object,'d1c2153977bed4bed04aa2efb41cfbb1ec0f42286fd059e1a5a73f69183eacbe');
  const host = fs.readFileSync(path.join(__dirname,'statistics-linux.S'));
  const probe = fs.readFileSync(path.join(__dirname,'form-probe.s'));
  pin(host,'5b697a45130dcb5bae8fb69adcc5cc6e40f0270ccebfd745fc23dd07ac32695a');
  pin(probe,'e8c09131ebe448d4c234b8ee6bbd626e97459e26fd926317b6a0adc85525b009');
  return { owned, object, host, probe, witness:reference(source,true),
    expected:moduleText.prepare(source,wire,owned)(fuel) };
}

function verifyImage(image, symbols, sections, code) {
  // Permit exactly one pinned executable segment, an empty-on-disk
  // 80-byte result buffer and a non-executable stack. No loader.
  const q = i => image.readBigUInt64LE(i);
  check(q(0) === 0x10102464c457fn && q(8) === 0n && q(16) === 0x1003e0002n &&
    q(24) === 0x401000n && q(32) === 64n && q(48) === 0x38004000000000n &&
    image.readUInt16LE(56) === 3);
  const segment = i => Array.from({length:7},(_,k)=>q(64+56*i+8*k));
  const same = (a,b) => a.every((x,i)=>x === b[i]);
  check(same(segment(0),[0x500000001n,4096n,0x401000n,0x401000n,10350n,10350n,4096n]));
  const data = segment(1), stack = segment(2);
  check(data[1]%4096n === 0n && data[1] <= BigInt(image.length) &&
    same(data,[0x600000001n,data[1],0x405000n,0x405000n,0n,80n,4096n]));
  check([8n,16n].includes(stack[6]) &&
    same(stack,[0x66474e551n,0n,0n,0n,0n,0n,stack[6]]));
  pin(image.subarray(4096,4096+10350),'d387607fafef3d3c54322ed7946c67a881b82e057c660e95fd8a6a2b76f334d3');
  check(linked(image,symbols,sections,code) === 4096+0x5e0);
}

function result(record, expected) {
  const answer = text.decode(record,'String',fuel);
  check(record.equals(text.encode(expected)) && !answer.fault);
  return answer.value;
}

// Internal builder has no execution path. It always derives its object
// and the independent assembler traversal from the pinned source.
function build(sources, input) {
  const plan = prepare(sources,input);
  const cwd = fs.mkdtempSync('/tmp/runelle-statistics-');
  const file = name => path.join(cwd,name);
  const read = name => fs.readFileSync(file(name));
  const write = (name,bytes) => fs.writeFileSync(file(name),bytes,{flag:'wx'});
  const options = { cwd, timeout:15000, maxBuffer:1024*1024,
    env:{ PATH:'/usr/bin:/bin', LC_ALL:'C' }, stdio:['pipe','pipe','pipe'] };
  const tool = (name,args) => execFileSync('/usr/bin/'+name,args,options);
  let stage = 'NativeAssembly';
  try {
    write('ref.s',plan.witness);
    tool('as',['--64','-o','ref.o','ref.s']);
    check(String(tool('readelf',['-r','ref.o'])).includes('There are no relocations'));
    tool('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
    const code = read('ref.bin');
    validate(plan.object,code);
    write('host.s',plan.host);
    write('probe.s',plan.probe);
    tool('as',['--64','--defsym','INPUT_FRAME=1','--defsym','TEXT_RESULT=1',
      '-o','host.o','host.s','probe.s']);
    write('main.o',plan.object);
    write('fixed.ld',script);
    stage = 'NativeLink';
    tool('ld',['-m','elf_x86_64','-static','-nostdlib','-z','noexecstack','-z','max-page-size=0x1000',
      '--build-id=none','--fatal-warnings','-T','fixed.ld','-o','app','host.o','main.o']);
    stage = 'NativeVerification';
    const image = read('app');
    const symbols = String(tool('readelf',['-W','-S','-s','app']));
    const sections = String(tool('objdump',['-h','-t','app']));
    verifyImage(image,symbols,sections,code);
    return { image, symbols, sections, code, owned:plan.owned, expected:plan.expected };
  } catch (error) {
    if (error.code === 'ENOENT') throw Error('MissingLinuxToolchain');
    throw Error(error.message === 'NativeVerification' ? error.message : stage);
  } finally { fs.rmSync(cwd,{recursive:true,force:true}); }
}

function runStatistics(sources, input) {
  if (process.platform !== 'linux' || process.arch !== 'x64') throw Error('UnsupportedTarget');
  if (process.env.RUNELLE_LINK || process.env.RUNELLE_KERNEL32) throw Error('UnsupportedToolchainOverride');
  const { image, owned, expected } = build(sources,input);
  const cwd = fs.mkdtempSync('/tmp/runelle-statistics-');
  const app = path.join(cwd,'app');
  try {
    fs.writeFileSync(app,image,{flag:'wx',mode:0o500});
    check(fs.readFileSync(app).equals(image));
    let record;
    try {
      record = execFileSync(app,[],{cwd,env:{},input:owned,timeout:5000,maxBuffer:1024,
        stdio:['pipe','pipe','pipe']});
    } catch { throw Error('NativeExecution'); }
    return result(record,expected);
  } finally { fs.rmSync(cwd,{recursive:true,force:true}); }
}
module.exports = { prepare, build, verifyImage, result, runStatistics };
