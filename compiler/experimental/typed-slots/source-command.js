'use strict';
function requireTarget(target) {
  if (target!=='linux-x64' || process.platform!=='linux' || process.arch!=='x64')
    throw Error('Requires Linux x64 and target linux-x64');
}

async function main(args,emit,name) {
  if (args.length!==1 && !(args.length===2 && args[1]==='--optimize'))
    throw Error('Usage: '+name+' linux-x64 [--optimize] < source.runelle');
  requireTarget(args[0]);
  const chunks=[];
  let size=0;
  for await (const chunk of process.stdin) {
    size+=chunk.length;
    if (size>8192) throw Error('Invalid scalar source');
    chunks.push(chunk);
  }
  const source=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Buffer.concat(chunks));
  const bytes=emit(source,args[0],args.length===2);
  process.stdout.once('error',()=>{
    console.error('Compiler output failed');
    process.exitCode=1;
  });
  process.stdout.write(bytes);
}

function command(name,emit,args=process.argv.slice(2)) {
  main(args,emit,name).catch(err=>{
    const line=err.detail?.line;
    console.error((err.detail?.code??err.message)+(line?' at line '+line:''));
    process.exitCode=1;
  });
}
module.exports={command,requireTarget};
