'use strict';

const {lower}=require('../../scalar');
const {fromScalarIR}=require('../../../ir/schema');
const {optimizeModule}=require('../../../ir/optimizer');
const {lowerAllocated,compileAllocated,lowerFourSites,compileFourSites,lowerWidePair,compileWidePair,lowerWideCalls,compileWideCalls,lowerRepeats,compileRepeats,lowerRepeatPair,compileRepeatPair}=require('./index');

const {command,requireTarget}=require('./source-command');

// The only input is source. No artifact, linked module map or host callback.
function compiler(plan,compile,data=null) {
  return function compileSource(source,target,optimize=false) {
    requireTarget(target);
    if (arguments.length>3 || typeof optimize!=='boolean') throw Error('Invalid compiler options');
    if (typeof source!=='string' || source.length>8192 || Buffer.byteLength(source)>8192 ||
        !source.isWellFormed() || source.includes('\0')) throw Error('Invalid scalar source');
    // lower invokes parseScalar. fromScalarIR verifies its tree before conversion.
    const original=data?require('./local-form')[data](source):fromScalarIR(lower(source));
    if (optimize) plan(original); // dead code must also fit the profile
    const mod=optimize ? optimizeModule(original).module : original;
    const {type,text}=compile(mod,target); // validates and checks final bounds
    return {type,object:elf(text)};
  };
}
const compileLocalSource=compiler(lowerAllocated,compileAllocated,'lowerLocal');
const compileMatchSource=compiler(lowerAllocated,compileAllocated,'lowerMatch');
const compileAllocatedSource=compiler(lowerAllocated,compileAllocated);
const compileFourSource=compiler(lowerFourSites,compileFourSites);
const compileWidePairSource=compiler(lowerWidePair,compileWidePair);
const compileWideSource=compiler(lowerWideCalls,compileWideCalls);
const compileSource=compiler(lowerRepeats,compileRepeats);
const compilePairSource=compiler(lowerRepeatPair,compileRepeatPair);

// Same closed ELF layout as ../linux-x64.js, with a distinct budget-taking
// symbol and adjusted string table. Keep raw text packaging private.
function elf(text) {
  if (!text.length || text.length > 65536) throw new Error('Invalid text size');
  const names = '\0.text\0.symtab\0.strtab\0.note.GNU-stack\0runelle_slots\0';
  const symbols = 64 + 5 * 64;
  const strings = symbols + 2 * 24;
  const start = Math.ceil((strings + names.length) / 16) * 16;
  const object = Buffer.alloc(start + text.length);
  const half = (at,n) => object.writeUInt16LE(n,at);
  const word = (at,n) => object.writeUInt32LE(n,at);
  const wide = (at,n) => object.writeBigUInt64LE(BigInt(n),at);
  object.write('\x7fELF\x02\x01\x01',0);
  half(16,1); half(18,62); word(20,1); wide(40,64);
  half(52,64); half(58,64); half(60,5); half(62,3);

  function section(i,name,type,flags,offset,size,align) {
    const p = 64 + i * 64;
    word(p,names.indexOf(name)); word(p+4,type); wide(p+8,flags);
    wide(p+24,offset); wide(p+32,size); wide(p+48,align);
  }
  section(1,'.text',1,6,start,text.length,16);
  section(2,'.symtab',2,0,symbols,48,8);
  word(232,3); word(236,1); wide(248,24); // string table, first global, stride
  section(3,'.strtab',3,0,strings,names.length,1);
  section(4,'.note.GNU-stack',1,0,start,0,1);
  word(symbols+24,names.indexOf('runelle_slots'));
  object[symbols+28] = 0x12; // global function
  half(symbols+30,1); wide(symbols+40,text.length);
  object.write(names,strings);
  text.copy(object,start);
  return object;
}

if (require.main===module) {
  const args=process.argv.slice(2);
  const pair=args[1]==='--two-repeats';
  const wide=args[1]==='--wide-calls';
  const both=args[1]==='--wide-pairs';
  const four=args[1]==='--four-sites';
  const match=args[1]==='--local-match';
  const local=args[1]==='--local-forms';
  const allocated=args[1]==='--allocated';
  if (match || local || allocated || four || both || pair || wide) args.splice(1,1);
  const emit=match?compileMatchSource:local?compileLocalSource:allocated?compileAllocatedSource:four?compileFourSource:both?compileWidePairSource:wide?compileWideSource:pair?compilePairSource:compileSource;
  command('source.js',(...inputs)=>emit(...inputs).object,args);
}
module.exports={compileMatchSource,compileLocalSource,compileAllocatedSource,compileFourSource,compileWidePairSource,compileWideSource,compileSource,compilePairSource};
