'use strict';
const {compileSource}=require('./index');
async function main(args) {
  if(args[0]!=='wasm32-unknown-unknown'||!(args.length===1||args.length===2&&args[1]==='--optimize'))
    throw Error('Usage: source.js wasm32-unknown-unknown [--optimize] < input.runelle');
  let size=0;
  const chunks=[];
  for await(const chunk of process.stdin){
    size+=chunk.length;
    if(size>8192)throw Error('Invalid scalar source');
    chunks.push(chunk);
  }
  const source=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Buffer.concat(chunks));
  const {bytes}=compileSource(source,args[0],args.length===2);
  process.stdout.once('error',()=>{process.exitCode=1;});
  process.stdout.write(bytes);
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>{
  console.error(e.detail?.code??e.message);
  process.exitCode=1;
});
