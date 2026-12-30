'use strict';
// Explicit COFF cross-compiler. No linker, executable input or runner.
const {lower}=require('../../scalar');
const {fromScalarIR}=require('../../../ir/schema');
const {optimizeModule}=require('../../../ir/optimizer');
const {lowerRepeatPair,compileWindowsPair}=require('./index');

function compile(source,target,optimize=false){
  if(target!=='windows-x64')throw Error('Expected windows-x64');
  if(arguments.length>3 || typeof optimize!=='boolean')throw Error('Invalid compiler options');
  if(typeof source!=='string'||source.length>8192||Buffer.byteLength(source)>8192||
     !source.isWellFormed()||source.includes('\0'))throw Error('Invalid scalar source');
  const original=fromScalarIR(lower(source));
  if(optimize)lowerRepeatPair(original);
  return compileWindowsPair(optimize?optimizeModule(original).module:original,target);
}
async function main(args){
  if(args[0]!=='windows-x64'||args[1]!=='--two-repeats'||
     !(args.length===2||args.length===3&&args[2]==='--optimize'))
    throw Error('Usage: win64-source.js windows-x64 --two-repeats [--optimize] < source.runelle');
  const chunks=[];
  let size=0;
  for await(const chunk of process.stdin){
    if((size+=chunk.length)>8192)throw Error('Invalid scalar source');
    chunks.push(chunk);
  }
  const source=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Buffer.concat(chunks));
  process.stdout.write(compile(source,args[0],args.length===3).object);
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>{
  console.error(e.detail?.code??e.message);
  process.exitCode=1;
});
module.exports={compile};
