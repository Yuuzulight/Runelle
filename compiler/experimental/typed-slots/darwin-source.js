'use strict';
// Explicit Intel Mach-O, no tool invocation or binary input.
const {lower}=require('../../scalar');
const {fromScalarIR}=require('../../../ir/schema');
const {optimizeModule}=require('../../../ir/optimizer');
const {lowerAllocated,compileDarwinAllocated,lowerFourSites,compileDarwinFour,lowerWidePair,lowerRepeatPair,compileDarwinWidePair,compileDarwinPair}=require('./index');

// Adapt the single-section MH_OBJECT layout in the Darwin leaf experiment.
// x86_64 text is 16-byte aligned, with one external definition and no fixups.
function object(text){
  if(!text.length||text.length>65536)throw Error('Invalid text length');
  const sym=Math.ceil((320+text.length)/8)*8;
  const b=Buffer.alloc(sym+32);
  function words(p,...ns){for(const n of ns){b.writeUInt32LE(n,p);p+=4;}}
  words(0,0xfeedfacf,0x01000007,3,1,4,280);
  words(32,0x19,152);
  words(64,text.length,0,320,0,text.length,0,7,7,1);
  b.write('__text',104);
  b.write('__TEXT',120);
  words(144,text.length,0,320,4,0,0,0x80000400);
  words(184,0x32,24,1,11<<16);
  words(208,2,24,sym,1,sym+16,16);
  words(232,0xb,80,0,0,0,1,1);
  text.copy(b,320);
  words(sym,1,0x10f);
  b.write('_runelle_slots',sym+17);
  return b;
}
function compiler(plan,emit,data=null){
  return function compile(source,target,optimize=false){
    if(target!=='darwin-x64')throw Error('Expected darwin-x64');
    if(arguments.length>3||typeof optimize!=='boolean')throw Error('Invalid compiler options');
    if(typeof source!=='string'||source.length>8192||Buffer.byteLength(source)>8192||
      !source.isWellFormed()||source.includes('\0'))throw Error('Invalid scalar source');
    const original=data?require('./local-form')[data](source):fromScalarIR(lower(source));
    if(optimize)plan(original);
    const {text,type}=emit(optimize?optimizeModule(original).module:original,target);
    return {type,object:object(text)};
  };
}
const compile=compiler(lowerRepeatPair,compileDarwinPair);
const compileWide=compiler(lowerWidePair,compileDarwinWidePair);
const compileFour=compiler(lowerFourSites,compileDarwinFour);
const compileLocal=compiler(lowerAllocated,compileDarwinAllocated,'lowerLocal');
const compileMatch=compiler(lowerAllocated,compileDarwinAllocated,'lowerMatch');
const compileAllocated=compiler(lowerAllocated,compileDarwinAllocated);
async function main(args){
  const match=args[1]==='--local-match';
  const local=args[1]==='--local-forms';
  const allocated=args[1]==='--allocated';
  const four=args[1]==='--four-sites';
  const wide=args[1]==='--wide-pairs';
  if(args[0]!=='darwin-x64'||(!match&&!local&&!allocated&&!four&&!wide&&args[1]!=='--two-repeats')||
     !(args.length===2||args.length===3&&args[2]==='--optimize'))
    throw Error('Usage: darwin-source.js darwin-x64 (--two-repeats|--wide-pairs|--four-sites|--allocated|--local-forms|--local-match) [--optimize] < source.runelle');
  let size=0;
  const chunks=[];
  for await(const chunk of process.stdin){
    if((size+=chunk.length)>8192)throw Error('Invalid scalar source');
    chunks.push(chunk);
  }
  const source=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Buffer.concat(chunks));
  process.stdout.write((match?compileMatch:local?compileLocal:allocated?compileAllocated:four?compileFour:wide?compileWide:compile)(source,args[0],args.length===3).object);
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>{
  console.error(e.detail?.code??e.message);
  process.exitCode=1;
});
module.exports={compileMatch,compileLocal,compileAllocated,compileFour,compileWide,compile};
