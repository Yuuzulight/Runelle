'use strict';
// Explicit COFF cross-compiler. No linker, executable input or runner.
const {lower}=require('../../scalar');
const {fromScalarIR}=require('../../../ir/schema');
const {optimizeModule}=require('../../../ir/optimizer');
const {lowerWindowsAllocated,compileWindowsAllocated,lowerFourSites,compileWindowsFour,lowerWidePair,compileWindowsWidePair,lowerRepeatPair,compileWindowsPair}=require('./index');

function compiler(plan,emit,data=null){
  return function compile(source,target,optimize=false){
    if(target!=='windows-x64')throw Error('Expected windows-x64');
    if(arguments.length>3 || typeof optimize!=='boolean')throw Error('Invalid compiler options');
    if(typeof source!=='string'||source.length>8192||Buffer.byteLength(source)>8192||
       !source.isWellFormed()||source.includes('\0'))throw Error('Invalid scalar source');
    const original=data?require('./local-form')[data](source):fromScalarIR(lower(source));
    if(optimize)plan(original);
    return emit(optimize?optimizeModule(original).module:original,target);
  }
}
const compile=compiler(lowerRepeatPair,compileWindowsPair);
const compileWide=compiler(lowerWidePair,compileWindowsWidePair);
const compileFour=compiler(lowerFourSites,compileWindowsFour);
const compileLocal=compiler(lowerWindowsAllocated,compileWindowsAllocated,'lowerLocal');
const compileMatch=compiler(lowerWindowsAllocated,compileWindowsAllocated,'lowerMatch');
const compileAllocated=compiler(lowerWindowsAllocated,compileWindowsAllocated);
async function main(args){
  const match=args[1]==='--local-match';
  const local=args[1]==='--local-forms';
  const allocated=args[1]==='--allocated';
  const four=args[1]==='--four-sites';
  const wide=args[1]==='--wide-pairs';
  if(args[0]!=='windows-x64'||(!match&&!local&&!allocated&&!four&&!wide&&args[1]!=='--two-repeats')||
     !(args.length===2||args.length===3&&args[2]==='--optimize'))
    throw Error('Usage: win64-source.js windows-x64 (--two-repeats|--wide-pairs|--four-sites|--allocated|--local-forms|--local-match) [--optimize] < source.runelle');
  const chunks=[];
  let size=0;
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
module.exports={compileMatch,compileLocal,compileAllocated,compileFour,compile,compileWide};
