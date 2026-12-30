'use strict';
// Opt-in Apple assembler source. Only bounded numeric plan fields and
// compiler-local labels reach the assembler. No user names or tool options.
const {lower}=require('../../scalar');
const {fromScalarIR}=require('../../../ir/schema');
const {optimizeModule}=require('../../../ir/optimizer');
const {lowerWidePair,lowerRepeatPair}=require('./index');

function compileTyped(mod,target){return encode(mod,target,false);}
function encode(mod,target,wide){
  if(target!=='darwin-arm64')throw Error('Expected darwin-arm64');
  const {frames,entry}=(wide?lowerWidePair:lowerRepeatPair)(mod);
  const lines=['.text','.p2align 2','.globl _runelle_leaf','_runelle_leaf:'];
  const emit=(...ops)=>lines.push(...ops);
  // Wide frames place eight outgoing stack words below saved inputs.
  const params=wide?32:0, slots=wide?96:32, size=wide?240:176;
  const acc='[sp, #'+(slots+128)+']', index='[sp, #'+(slots+132)+']';
  const load=(r,i)=>'ldr w'+r+', [sp, #'+(slots+4*i)+']';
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
          case 'param':emit('ldr w9, [sp, #'+(params+4*s.param)+']');break;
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
            s.args.forEach((a,i)=>{
              if(i<8)emit(load(i+1,a));
              else emit(load(9,a),'str w9, [sp, #'+(4*(i-8))+']');
            });
            invoke(s.callee);
            break;
          case 'repeat':
            emit(load(9,s.count),'movz w10, #10000','cmp w9, w10','b.hi '+p+'invalid',
              load(9,s.seed),'str w9, '+acc,'str wzr, '+index,label+'loop:',
              'ldr w1, '+acc,'ldr w2, '+index,load(9,s.count),
              'cmp w2, w9','b.hs '+label+'end');
            invoke(s.callee);
            emit('str w9, '+acc,'ldr w10, '+index,'add w10, w10, #1',
              'str w10, '+index,'b '+label+'loop',label+'end:','mov w9, w1');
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
        emit('str w9, [sp, #'+(slots+4*s.out)+']');
      }
      emit(load(9,result));
    }
    emit('LF'+id+':','stp x29, x30, [sp, #-16]!','mov x29, sp','sub sp, sp, #'+size);
    frame.params.forEach((_,i)=>{
      if(i>=8)emit('ldr w9, [x29, #'+(16+4*(i-8))+']');
      emit('str w'+(i<8?i+1:9)+', [sp, #'+(params+4*i)+']');
    });
    if(id===entry)emit('movz w10, #10000','cmp w0, w10','b.hi '+p+'empty');
    block(frame.body);
    emit('mov w1, w9','movz w2, #0','b '+p+'return',
      p+'overflow:','movz w2, #1','b '+p+'fault',
      p+'division:','movz w2, #2','b '+p+'fault',
      p+'empty:','movz w0, #0',p+'invalid:','movz w2, #3',
      p+'fault:','movz w1, #0',p+'return:','add sp, sp, #'+size,'ldp x29, x30, [sp], #16','ret');
  }
  return {type:frames[entry].type,assembly:lines.join('\n')+'\n'};
}
function compiler(wide){
  return function compile(source,target,optimize=false){
    if(target!=='darwin-arm64')throw Error('Expected darwin-arm64');
    if(arguments.length>3||typeof optimize!=='boolean')throw Error('Invalid compiler options');
    if(typeof source!=='string'||source.length>8192||Buffer.byteLength(source)>8192||
      !source.isWellFormed()||source.includes('\0'))throw Error('Invalid scalar source');
    const original=fromScalarIR(lower(source));
    if(optimize)(wide?lowerWidePair:lowerRepeatPair)(original);
    return encode(optimize?optimizeModule(original).module:original,target,wide);
  };
}
const compile=compiler(false),compileWide=compiler(true);
async function main(args){
  const wide=args[1]==='--wide-pairs';
  if(args[0]!=='darwin-arm64'||(!wide&&args[1]!=='--two-repeats')||
     !(args.length===2||args.length===3&&args[2]==='--optimize'))
    throw Error('Usage: a64-source.js darwin-arm64 (--two-repeats|--wide-pairs) [--optimize] < source.runelle');
  let size=0;
  const chunks=[];
  for await(const chunk of process.stdin){
    if((size+=chunk.length)>8192)throw Error('Invalid scalar source');
    chunks.push(chunk);
  }
  const source=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Buffer.concat(chunks));
  process.stdout.write((wide?compileWide:compile)(source,args[0],args.length===3).assembly);
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>{
  console.error(e.detail?.code??e.message);
  process.exitCode=1;
});
module.exports={compileWide,compile,compileTyped};
