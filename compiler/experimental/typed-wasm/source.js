'use strict';
const backend=require('./index');
async function main(args) {
  const pair=args[1]==='--two-repeats';
  const wide=args[1]==='--wide-pairs';
  const four=args[1]==='--four-sites';
  const match=args[1]==='--local-match';
  const local=args[1]==='--local-forms';
  const allocated=args[1]==='--allocated';
  if(match||local||allocated||four||wide||pair)args.splice(1,1);
  const {compileSource}=match?backend.localMatch:local?backend.localForms:allocated?backend.allocated:four?backend.fourSites:wide?backend.widePairs:pair?backend.twoRepeats:backend;
  if(args[0]!=='wasm32-unknown-unknown'||!(args.length===1||args.length===2&&args[1]==='--optimize'))
    throw Error('Usage: source.js wasm32-unknown-unknown [--two-repeats|--wide-pairs|--four-sites|--allocated|--local-forms|--local-match] [--optimize] < input.runelle');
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
