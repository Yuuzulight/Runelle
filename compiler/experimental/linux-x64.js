'use strict';

const { lower } = require('../scalar');
const { sysvText, sysvPairText, sysvRotationText, sysvDecisionText, sysvBoundedText, sysvShiftText } = require('../x64');

// Closed ET_REL: all rel32 references resolve inside .text in the encoder.
// Section headers follow the ELF header, then symbols, strings and code.
function build(source, target, pair, rotation=false, decision=false, profile=null) {
  if (target !== 'linux-x64') throw new Error('Unsupported target');
  if (typeof source !== 'string' || Buffer.byteLength(source) > 65536)
    throw new Error('Invalid source');
  return encodeObject(lower(source),pair,rotation,decision,profile);
}

function encodeObject(ir,pair,rotation,decision,profile) {
  // Preserve the specialized two-function product entry. Larger programs
  // already use the decision encoder under the product profile.
  const encode = profile==='dense' ? tree=>require('./fixed/lower')(tree,true,true)
    : profile==='terminal' ? tree=>require('./fixed/lower')(tree,true)
    : profile==='literal' ? require('./fixed/lower')
    : profile==='remainder' ? require('./remainder/lower')
    : profile==='accumulate' ? require('./accumulator/lower')
    : profile==='index' ? require('../x64').sysvIndexText
    : profile==='share' ? require('../x64').sysvShareText
    : profile==='guard' ? require('../x64').sysvGuardText
    : profile==='range' ? require('../x64').sysvRankRangeText
    : profile==='rank' ? require('../x64').sysvRankText
    : profile==='branch' && ir.length>2 ? tree=>require('./inline').inlineText(tree,true)
    : profile==='inline' && ir.length>2 ? require('./inline').inlineText
    : profile==='shift' && ir.length>2 ? sysvShiftText
    : profile==='bounded' && ir.length>2 ? sysvBoundedText
    : profile ? require('./product/lower').productText
    : decision ? sysvDecisionText : rotation ? sysvRotationText : pair ? sysvPairText : sysvText;
  const text = encode(ir); // verifies before encoding
  return packText(text,pair,ir.at(-1)[1]);
}

function packText(text,pair,type) {
  if (!text.length || text.length > 2 ** 22) throw new Error('Invalid text size');
  const symbol = pair ? 'pairi32' : 'execute';
  const names = '\0.text\0.symtab\0.strtab\0.note.GNU-stack\0'+symbol+'\0';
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
  word(symbols+24,names.indexOf(symbol));
  object[symbols+28] = 0x12; // global function
  half(symbols+30,1); wide(symbols+40,text.length);
  object.write(names,strings);
  text.copy(object,start);
  return { object, type };
}

function compile(source,target) { return build(source,target,false); }
function compilePair(source,target) { return build(source,target,true); }

function compilePairRotation(source,target) { return build(source,target,true,true); }

function compilePairDecision(source,target) { return build(source,target,true,false,true); }

function compilePairProduct(source,target) { return build(source,target,true,false,false,'product'); }

function compilePairBounded(source,target) { return build(source,target,true,false,false,'bounded'); }

function compilePairShift(source,target) { return build(source,target,true,false,false,'shift'); }

function compilePairInline(source,target) { return build(source,target,true,false,false,'inline'); }

// Separate graph API. Only linked source can enter the private encoder.
// Keep the ordinary metered profiles and the existing pair signature check.
function graphObject(source,libraries,target,pair) {
  if(target!=='linux-x64') throw new Error('Unsupported target');
  const ir=require('./graph/lower').lowerGraph(source,libraries);
  return encodeObject(ir,pair,false,false,null);
}
function compileModules(source,libraries,target) {
  if(arguments.length!==3) throw new Error('Invalid graph arguments');
  return graphObject(source,libraries,target,false);
}
function compilePairModules(source,libraries,target) {
  if(arguments.length!==3) throw new Error('Invalid graph arguments');
  return graphObject(source,libraries,target,true);
}

function compilePairBranch(source,target) {
  if(arguments.length!==2) throw new Error('Invalid compiler arguments');
  return build(source,target,true,false,false,'branch');
}

function compilePairRank(source,target) {
  if(arguments.length!==2) throw new Error('Invalid compiler arguments');
  return build(source,target,true,false,true,'rank');
}

function compilePairRankRange(source,target) {
  if(arguments.length!==2) throw new Error('Invalid compiler arguments');
  return build(source,target,true,false,true,'range');
}

function compilePairGuard(source,target) {
  if(arguments.length!==2) throw new Error('Invalid compiler arguments');
  return build(source,target,true,false,true,'guard');
}

function compilePairShare(source,target) {
  if(arguments.length!==2) throw new Error('Invalid compiler arguments');
  return build(source,target,true,false,true,'share');
}

function compilePairIndex(source,target) {
  if(arguments.length!==2) throw new Error('Invalid compiler arguments');
  return build(source,target,true,false,true,'index');
}

function compilePairAccumulate(source,target) {
  if(arguments.length!==2) throw new Error('Invalid compiler arguments');
  return build(source,target,true,false,true,'accumulate');
}

function compilePairRemainder(source,target) {
  if(arguments.length!==2) throw new Error('Invalid compiler arguments');
  return build(source,target,true,false,true,'remainder');
}

function compilePairLiteral(source,target) {
  if(arguments.length!==2) throw new Error('Invalid compiler arguments');
  return build(source,target,true,false,false,'literal');
}

function compilePairTerminal(source,target) {
  if(arguments.length!==2) throw new Error('Invalid compiler arguments');
  return build(source,target,true,false,false,'terminal');
}

function compilePairDense(source,target) {
  if(arguments.length!==2) throw new Error('Invalid compiler arguments');
  return build(source,target,true,false,false,'dense');
}

function compilePairLocal(source,target) {
  if(arguments.length!==2||target!=='linux-x64') throw Error('Unsupported target');
  const {text,ops}=require('./scan-leaf/leaf').localPair(source);
  return {...packText(text,true,'Int'),ops};
}

function compilePairBudget(source,target) {
  if(arguments.length!==2||target!=='linux-x64') throw Error('Unsupported target');
  const {text,ops,bound}=require('./scan-leaf/leaf').localPair(source,true);
  return {...packText(text,true,'Int'),ops,bound};
}

function compilePairRegisters(source,target) {
  if(arguments.length!==2) throw Error('Unsupported target');
  return allocatePair(compilePairBudget(source,target));
}

function compilePairPath(source,target) {
  if(arguments.length!==2||target!=='linux-x64') throw Error('Unsupported target');
  const {text,ops,bound}=require('./scan-leaf/leaf').localPair(source,'path');
  return allocatePair({...packText(text,true,'Int'),ops,bound});
}

function allocatePair(prior) {
  if(prior.bound>10000||!prior.ops.some(([op])=>op==='finished')) return prior;
  const regs=require('./scan-leaf/registers').allocate(prior.ops,true);
  if(!regs?.size||!require('./scan-leaf/registers/proof')(prior.ops,regs,true)) return prior;
  const text=require('./scan-leaf/machine').encode(prior.ops,regs,true);
  return {...packText(text,true,'Int'),ops:prior.ops,bound:prior.bound,regs};
}

function compilePairCopies(source,target) {
  if(arguments.length!==2) throw Error('Unsupported target');
  const prior=compilePairPath(source,target);
  const {ops,regs}=prior;
  if(!regs) return prior;
  const skip=require('./power/copies')(ops,regs);
  if(!skip.size||!require('./power/copies/proof')(ops,regs,skip)) return prior;
  const text=require('./scan-leaf/machine').encode(ops.filter((_,i)=>!skip.has(i)),regs,true);
  return {...prior,...packText(text,true,'Int'),skip};
}

function compilePairHelpers(source,target) {
  if(arguments.length!==2||target!=="linux-x64") throw Error("Unsupported target");
  const {text,ops}=require("./scan-leaf/leaf").helpers(source);
  return {...packText(text,true,"Int"),ops};
}

function compilePairRange(source,target) {
  if(arguments.length!==2||target!=='linux-x64') throw Error('Unsupported target');
  const {text,ops,bound}=require('./scan-leaf/leaf').range(source);
  return allocatePair({...packText(text,true,'Int'),ops,bound});
}

module.exports = { compilePairRange, compilePairHelpers, compilePairCopies, compilePairPath, compilePairRegisters, compilePairBudget, compilePairLocal, compilePairDense, compilePairTerminal, compilePairLiteral, compilePairRemainder, compilePairAccumulate, compilePairIndex, compilePairShare, compilePairGuard, compilePairRankRange, compilePairRank, compilePairBranch, compileModules, compilePairModules, compilePairInline, compilePairShift, compilePairBounded, compilePairProduct, compilePairDecision, compile, compilePair, compilePairRotation };
