'use strict';
// Opt-in Apple assembler source. Only bounded numeric plan fields and
// compiler-local labels reach the assembler. No user names or tool options.
const {lower}=require('../../scalar');
const {fromScalarIR}=require('../../../ir/schema');
const {optimizeModule}=require('../../../ir/optimizer');
const {lowerRepeatPair}=require('./index');

function compileTyped(mod,target){
  if(target!=='darwin-arm64')throw Error('Expected darwin-arm64');
  const {frames,entry}=lowerRepeatPair(mod);
  const lines=['.text','.p2align 2','.globl _runelle_leaf','_runelle_leaf:'];
  const emit=(...ops)=>lines.push(...ops);
  // SP+0..31 saved parameters, +32..159 immutable slots, +160/+164
  // accumulator and index. The saved frame record is at SP+176.
  const load=(r,i)=>'ldr w'+r+', [sp, #'+(32+4*i)+']';
  let seq=0;
  for(const id of [entry,...frames.slice(0,entry).keys()]){
    const frame=frames[id],p='LF'+id+'_';
    function invoke(callee){
      emit('bl LF'+callee,'cbnz w2, '+p+'return','mov w9, w1');
    }
    function block({steps,result}){
      for(const s of steps){
        const label='LI'+(++seq)+'_';
        if(s.cost)emit('movz w10, #'+s.cost,'subs w0, w0, w10','b.lo '+p+'empty');
        switch(s.op){
          case 'charge':continue;
          case 'const':
            emit('movz w9, #'+(s.value&65535),'movk w9, #'+(s.value>>>16)+', lsl #16');
            break;
          case 'param':emit('ldr w9, [sp, #'+4*s.param+']');break;
          case 'copy':emit(load(9,s.left));break;
          case 'not':emit(load(9,s.left),'eor w9, w9, #1');break;
          case 'if':
            emit(load(9,s.left),'cbz w9, '+label+'no');
            block(s.yes);
            emit('b '+label+'end',label+'no:');
            block(s.no);
            emit(label+'end:');
            break;
          case 'call':
            s.args.forEach((a,i)=>emit(load(i+1,a)));
            invoke(s.callee);
            break;
          case 'repeat':
            emit(load(9,s.count),'movz w10, #10000','cmp w9, w10','b.hi '+p+'invalid',
              load(9,s.seed),'str w9, [sp, #160]','str wzr, [sp, #164]',label+'loop:',
              'ldr w1, [sp, #160]','ldr w2, [sp, #164]',load(9,s.count),
              'cmp w2, w9','b.hs '+label+'end');
            invoke(s.callee);
            emit('str w9, [sp, #160]','ldr w10, [sp, #164]','add w10, w10, #1',
              'str w10, [sp, #164]','b '+label+'loop',label+'end:','mov w9, w1');
            break;
          default:
            emit(load(9,s.left),load(10,s.right));
            switch(s.op){
              case 'lt':case 'eq':emit('cmp w9, w10','cset w9, '+s.op);break;
              case 'add':case 'sub':
                emit(s.op+'s w9, w9, w10','b.vs '+p+'overflow');break;
              case 'mul':
                emit('smull x11, w9, w10','cmp x11, w11, sxtw','b.ne '+p+'overflow','mov w9, w11');break;
              case 'div':
                emit('cbz w10, '+p+'division','cmn w10, #1','b.ne '+label+'divide',
                  'cmp wzr, w9','b.vs '+p+'overflow',label+'divide:','sdiv w9, w9, w10');break;
              default:throw Error('Unsupported A64 step');
            }
        }
        emit('str w9, [sp, #'+(32+4*s.out)+']');
      }
      emit(load(9,result));
    }
    emit('LF'+id+':','stp x29, x30, [sp, #-16]!','mov x29, sp','sub sp, sp, #176');
    frame.params.forEach((_,i)=>emit('str w'+(i+1)+', [sp, #'+4*i+']'));
    if(id===entry)emit('movz w10, #10000','cmp w0, w10','b.hi '+p+'empty');
    block(frame.body);
    emit('mov w1, w9','movz w2, #0','b '+p+'return',
      p+'overflow:','movz w2, #1','b '+p+'fault',
      p+'division:','movz w2, #2','b '+p+'fault',
      p+'empty:','movz w0, #0',p+'invalid:','movz w2, #3',
      p+'fault:','movz w1, #0',p+'return:','add sp, sp, #176','ldp x29, x30, [sp], #16','ret');
  }
  return {type:frames[entry].type,assembly:lines.join('\n')+'\n'};
}
function compile(source,target,optimize=false){
  if(target!=='darwin-arm64')throw Error('Expected darwin-arm64');
  if(arguments.length>3||typeof optimize!=='boolean')throw Error('Invalid compiler options');
  if(typeof source!=='string'||source.length>8192||Buffer.byteLength(source)>8192||
    !source.isWellFormed()||source.includes('\0'))throw Error('Invalid scalar source');
  const original=fromScalarIR(lower(source));
  if(optimize)lowerRepeatPair(original);
  return compileTyped(optimize?optimizeModule(original).module:original,target);
}
async function main(args){
  if(args[0]!=='darwin-arm64'||args[1]!=='--two-repeats'||
     !(args.length===2||args.length===3&&args[2]==='--optimize'))
    throw Error('Usage: a64-source.js darwin-arm64 --two-repeats [--optimize] < source.runelle');
  let size=0;
  const chunks=[];
  for await(const chunk of process.stdin){
    if((size+=chunk.length)>8192)throw Error('Invalid scalar source');
    chunks.push(chunk);
  }
  const source=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Buffer.concat(chunks));
  process.stdout.write(compile(source,args[0],args.length===3).assembly);
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>{
  console.error(e.detail?.code??e.message);
  process.exitCode=1;
});
module.exports={compile,compileTyped};
