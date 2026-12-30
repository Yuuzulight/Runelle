'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const pins = {
  as: '07dd8551ea0aa065975e4dddb8e1bb7dc308d12d54eca22c3858db79467c7cb9',
  'ld.bfd': 'd2766988b6a1b1d1518cdc09242e726d1f24e151e16410ada3092b11ffd9081b',
};
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function check(ok, code) { if (!ok) throw Error(code); }

function verifyTools() {
  check(process.platform === 'linux' && process.arch === 'x64', 'UnsupportedTarget');
  for (const [name, pin] of Object.entries(pins)) {
    const file = '/usr/bin/' + name;
    check(fs.existsSync(file) && digest(fs.readFileSync(file)) === pin, 'UnsupportedToolchain');
  }
}

function tool(dir, name, args, input) {
  const r = spawnSync('/usr/bin/' + name, args, {
    cwd: dir, input, env: { LC_ALL: 'C' }, timeout: 5000, maxBuffer: 65536,
  });
  check(r.status === 0 && !r.stderr.length, 'ToolFailure');
  return r.stdout.toString();
}

const { tokenizePure } = require('../../runelle/strings');
const { Fault } = require('../../runelle/check');
const { resolve } = require('../float32-source');

function profile(source) {
  if (typeof source !== 'string' || Buffer.byteLength(source)>8192) throw new Fault('Source');
  const fn = resolve(source);
  const {tokens} = tokenizePure(source);
  let count = 0;
  for (const token of tokens.slice(tokens.findIndex(t=>t.word === '{')))
    if (token.word === ')' && ++count>62) throw new Fault('TreeLimit',token.line);
  return {fn,tokens};
}

// Recursively lower checked source, never interpolating identifiers or data.
function assembly(source) {
  const {fn,tokens} = profile(source);
  const first = tokens.findIndex(t=>t.word==='(')+1;
  const names = Array.from({length:fn.arity},(_,i)=>tokens[first+4*i].word);
  let cursor = tokens.findIndex(t=>t.word==='{')+2;
  const steps = [];
  function visit() {
    const word = tokens[cursor++].word;
    const i = names.indexOf(word);
    if (i>=0) return 128+4*i;
    check(word==='add' || word==='mul','OperationMismatch');
    check(tokens[cursor++].word==='(','SyntaxMismatch');
    const left = visit();
    check(tokens[cursor++].word===',','SyntaxMismatch');
    const right = visit();
    check(tokens[cursor++].word===')','SyntaxMismatch');
    const out = 128+4*(fn.arity+steps.length);
    steps.push('    step '+word+'ss,'+[left,right,out,4+steps.length].join(','));
    return out;
  }
  const root = visit();
  check(cursor===tokens.length-1,'SyntaxMismatch');
  const template = fs.readFileSync(path.join(__dirname,'tree.s.in'));
  check(digest(template)==='27ac860a05ff884e9a85ecca9df2253117a5c66267e75bab8d75efe2ebfe062e',
    'AssemblyMismatch');
  return template.toString().replace('@SIZE@',String(4*fn.arity))
    .replace('@STEPS@',steps.join('\n')).replace('@ROOT@',String(root));
}

// Independently reduce calls at closing parentheses while decoding the
// machine code. Never trust the lowering's operands, schedule or root.
function verifyFile(bytes,kind,source) {
  const {fn,tokens} = profile(source);
  const object = kind==='object';
  check(object || kind==='image','KindMismatch');
  check(Buffer.isBuffer(bytes) && bytes.length===(object?4840:8448),'SizeMismatch');
  const start = object ? 64 : 4096;
  const text = bytes.subarray(start,start+0x102e);
  check(text.readUInt32LE(9)===fn.arity*4,'FrameMismatch');
  let p = 256;
  function take(hex) {
    const expected = Buffer.from(hex,'hex');
    check(text.subarray(p,p+expected.length).equals(expected),'InstructionMismatch');
    p += expected.length;
  }
  function number(n) {
    check(text.readInt32LE(p)===n,'ImmediateMismatch');
    p += 4;
  }
  const params = new Map(), stack = [], lines = [];
  const brace = tokens.findIndex(t=>t.word==='{');
  for (let i=0;i<brace;i++)
    if (tokens[i+1].word===':') params.set(tokens[i].word,params.size);
  check(params.size===fn.arity,'ParameterMismatch');
  for (const token of tokens.slice(brace+2,-1)) {
    const {word} = token;
    if (word==='(' || word===',') continue;
    if (word!==')') {
      stack.push(params.get(word) ?? token);
      continue;
    }
    const right=stack.pop(), left=stack.pop(), op=stack.pop();
    check(op.word==='add' || op.word==='mul','OperationMismatch');
    const target=fn.arity+lines.length;
    check(Number.isInteger(left) && left>=0 && left<target &&
          Number.isInteger(right) && right>=0 && right<target && target<78,'SlotMismatch');
    take('f30f108424'); number(128+left*4); // movss
    take(op.word==='mul'?'f30f598424':'f30f588424'); number(128+right*4);
    take('660f7ec089c281e2ffffff7f81fa0000807fbf'); // bits, magnitude, compare, mov edi
    number(4+lines.length);
    take('0f83'); number(0x49-(p+4)); // jae to restore MXCSR and exit
    take('85d20f44c2898424'); number(128+target*4); // canonical zero, store
    stack.push(target);
    lines.push(op.line);
  }
  take('e9'); number(4096-(p+4));
  check(p<=4096 && text.subarray(p,4096).every(b=>b===0xcc),'PaddingMismatch');
  check(stack.length===1 && text.readUInt32LE(4114)===128+stack[0]*4,'RootMismatch');

  // All variable fields checked above. Pin everything else, including
  // ELF layout, read/guard loops, MXCSR handling, output and exit paths.
  const fixed = Buffer.from(bytes);
  fixed.fill(0,start+9,start+13);
  fixed.fill(0,start+256,start+4096);
  fixed.fill(0,start+4114,start+4118);
  const pin = object ? '4e57c8450a11f87f35ad2d9ef0db32965449b359c8373c082f86a831c78e8771'
    : '8109717ef360acd4f9d1598a81584621830d560cc96bfe339bf827b98e6df8fc';
  check(digest(fixed)===pin,'FileMismatch');
  return {text,lines};
}

function build(dir,source) {
  verifyTools();
  tool(dir,'as',['--64','--fatal-warnings','-o','unit.o'],assembly(source));
  const obj = verifyFile(fs.readFileSync(path.join(dir,'unit.o')),'object',source);
  tool(dir,'ld.bfd',['-m','elf_x86_64','-static','-s','-z','noexecstack','--build-id=none',
    '-e','_start','-o','proof','unit.o']);
  const image = fs.readFileSync(path.join(dir,'proof'));
  const {text,lines} = verifyFile(image,'image',source);
  check(text.equals(obj.text),'LinkMismatch');
  return {image,lines};
}
module.exports = {verifyTools,verifyFile,profile,build};
