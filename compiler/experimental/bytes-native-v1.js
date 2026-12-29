'use strict';

// Private fixture compiler and separate in-memory expression compiler.
const { lower, verify } = require('./bytes-ir-v1');
const int = (op,k,...args) => [op,'Int',k,args];
const input = ['input','Bytes',null,[]];
const length = int('length',null,input);
const literal = n => int('const',n);
const byte = index => int('byte',null,input,index);
const fixtures = new Map();
function fixture(id,expr,root,step=false) {
  const fn = step ? 'fn f(a:Int,b:Int)->Int{return a} ' : '';
  const functions = step ? [[['Int','Int'],'Int',int('param',0)]] : [];
  functions.push([[],'Int',root]);
  fixtures.set(id,{source:'program input Bytes '+fn+'return '+expr,
    wire:JSON.stringify([1,functions])});
}
fixture('length','length(input())',length);
for (const n of [-2147483648,-1,0,1,255,256,2147483647])
  fixture(String(n),'byte(input(),'+n+')',byte(literal(n)));
fixture('indirect','byte(input(),byte(input(),0))',byte(byte(literal(0))));
fixture('division','byte(input(),div(1,0))',byte(int('div',null,literal(1),literal(0))));
fixture('ordered','byte(input(),div(byte(input(),0),0))',
  byte(int('div',null,byte(literal(0)),literal(0))));
fixture('lazy','if true {length(input())} else {byte(input(),0)}',
  int('if',null,['const','Bool',1,[]],length,byte(literal(0))));
for (const n of [9995,9996])
  fixture('repeat'+n,'byte(input(),repeat('+n+',0,f))',
    byte(int('repeat',0,literal(n),literal(0))),true);

function identify(id,wire) {
  verify(wire);
  if (!fixtures.has(id) || fixtures.get(id).wire !== wire)
    throw Error('Unexpected fixture');
}

// RDI stays fixed. EAX holds values, EDX counts visits, R8D counts loads.
// Only short local branches, no stack adjustments or callee-saved registers.
function emit(functions) {
  const code = [], labels = new Map(), branches = [];
  const put = (...bytes) => code.push(...bytes);
  const immediate = n => put(n&255,n>>>8&255,n>>>16&255,n>>>24);
  const label = name => labels.set(name,code.length);
  function jump(op,name) {
    put(op,0);
    branches.push([code.length-1,name]);
  }
  function charge() {
    put(0x81,0xfa); immediate(10000); // cmp edx,10000
    jump(0x73,'limit');
    put(0xff,0xc2);
  }
  function visit([op,,k,args]) {
    charge();
    switch (op) {
      case 'input': return; // address already in RDI
      case 'const': put(0xb8); immediate(k); return;
      case 'length': visit(args[0]); put(0x8b,0x47,4); return;
      case 'byte':
        visit(args[0]); visit(args[1]);
        if (args[1][0] === 'div') return; // index always faults
        put(0x85,0xc0); jump(0x78,'bounds'); // negative
        put(0x3b,0x47,4); jump(0x7d,'bounds');
        put(0x0f,0xb6,0x44,0x07,8,0x41,0xff,0xc0);
        return;
      case 'div': // both fixtures divide by literal zero
        visit(args[0]); visit(args[1]); jump(0xeb,'division'); return;
      case 'if': // exclusively constant true
        visit(args[0]); visit(args[1]); return;
      case 'repeat': // positive count, identity step returns its seed
        visit(args[0]); put(0x89,0xc1); visit(args[1]);
        label('step'); charge(); put(0xff,0xc9); jump(0x75,'step'); return;
      default: throw Error('Unsupported node');
    }
  }
  put(0x31,0xd2,0x45,0x31,0xc0);
  visit(functions.at(-1)[2]);
  label('done');
  put(0x49,0xc1,0xe0,32,0x4c,0x09,0xc2,0xc3);
  for (const [name,n] of [['bounds',3],['division',1],['limit',2]]) {
    label(name); put(0xb8); immediate(0x80000000+n); jump(0xeb,'done');
  }
  for (const [at,name] of branches) {
    const delta = labels.get(name)-at-1;
    if (!Number.isInteger(delta) || delta < -128 || delta > 127) throw Error('Branch');
    code[at] = delta&255;
  }
  return Buffer.from(code);
}

// Closed ET_REL following the scalar experiment layout, STV_HIDDEN.
function objectFile(text) {
  const names = '\0.text\0.symtab\0.strtab\0.note.GNU-stack\0extract\0';
  const b = Buffer.alloc(480+text.length);
  b.write('\x7fELF\x02\x01\x01');
  b.writeUInt16LE(1,16); b.writeUInt16LE(62,18); b.writeUInt32LE(1,20);
  b.writeBigUInt64LE(64n,40);
  b.writeUInt16LE(64,52); b.writeUInt16LE(64,58);
  b.writeUInt16LE(5,60); b.writeUInt16LE(3,62);
  function section(i,name,type,flags,start,size,align) {
    const p = 64+i*64;
    b.writeUInt32LE(names.indexOf(name),p);
    b.writeUInt32LE(type,p+4);
    b.writeBigUInt64LE(BigInt(flags),p+8);
    b.writeBigUInt64LE(BigInt(start),p+24);
    b.writeBigUInt64LE(BigInt(size),p+32);
    b.writeBigUInt64LE(BigInt(align),p+48);
  }
  section(1,'.text',1,6,480,text.length,16);
  section(2,'.symtab',2,0,384,48,8);
  b.writeUInt32LE(3,232); b.writeUInt32LE(1,236); b.writeBigUInt64LE(24n,248);
  section(3,'.strtab',3,0,432,names.length,1);
  section(4,'.note.GNU-stack',1,0,480,0,1);
  b.writeUInt32LE(names.indexOf('extract'),408);
  b[412]=0x12; b[413]=2; b.writeUInt16LE(1,414);
  b.writeBigUInt64LE(BigInt(text.length),424);
  b.write(names,432);
  text.copy(b,480);
  return b;
}
function compile(id) {
  if (id==='pcm16') {
    const {source,wire,text} = require('./pcm16-native-v1').compilePCM();
    return {source,wire,object:objectFile(text)};
  }
  if (!fixtures.has(id)) throw Error('Unexpected fixture');
  const {source} = fixtures.get(id);
  const wire = lower(source);
  identify(id,wire);
  return {source,wire,object:objectFile(emit(JSON.parse(wire)[1]))};
}
// No linking or execution here. Only the closed tests may execute fixtures.
function compileExpression(source,group=true) {
  const wire = lower(source);
  const text = require('./pcm16-native-v1').expressionText(wire,group);
  return {source,wire,object:objectFile(text)};
}
function compileExplicit(wire,plan) {
  return objectFile(require('./bytes-explicit-native-v1').explicitText(wire,plan));
}
function compileConditional(wire,plan) {
  return objectFile(require('./bytes-explicit-native-v1').conditionalText(wire,plan));
}
function compileRepeat(wire,plan) {
  return objectFile(require('./bytes-explicit-native-v1').repeatText(wire,plan));
}
function compileAllocated(wire,plan,allocation) {
  return objectFile(require('./bytes-explicit-native-v1').allocatedText(wire,plan,allocation));
}
function compileRanged(wire,plan,allocation,certificate) {
  return objectFile(require('./bytes-explicit-native-v1').rangedText(wire,plan,allocation,certificate));
}
module.exports = {compile,identify,compileExpression,compileExplicit,compileConditional,compileRepeat,compileAllocated,compileRanged};
