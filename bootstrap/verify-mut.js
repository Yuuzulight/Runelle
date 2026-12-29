'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');

if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Requires Windows x64');
const root = __dirname;
const linker = process.env.RUNELLE_LINK;
const sdk = process.env.RUNELLE_KERNEL32;
assert.ok(linker && path.isAbsolute(linker) && fs.statSync(linker).isFile(), 'Set RUNELLE_LINK');
assert.ok(sdk && path.isAbsolute(sdk) && fs.statSync(sdk).isFile(), 'Set RUNELLE_KERNEL32');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-mut-'));
const compiler = path.join(root, 'compiler.runelle');
const compilerSource = fs.readFileSync(compiler);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function execute(command, args, input) {
  const result = spawnSync(command, args, {
    cwd: dir, input, windowsHide: true, timeout: 120000, maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  assert.ok(Number.isInteger(result.status), String(result.signal));
  return result;
}
function run(command, args, input, expected = 0) {
  const result = execute(command, args, input);
  // Windows process exit codes are 32-bit values; compare the signed Int32.
  assert.equal(result.status | 0, expected, String(result.stderr));
  assert.equal(result.stderr.length, 0, String(result.stderr));
  return result.stdout;
}
function build(bin, exe) {
  run('pwsh', ['-NoProfile', '-File', path.join(root, 'runtime', 'package.ps1'),
    '-Blob', bin, '-Out', exe, '-ToolDir', path.dirname(linker), '-Kernel32', sdk]);
}
function compile(exe, source, invalid = false) {
  let raw;
  try { raw = run(exe, [], Buffer.from(source), invalid ? 2 : 0); }
  catch (error) { error.message += '\nCompiling fixture: ' + source.slice(0, 300); throw error; }
  assert.equal(raw.length === 0, invalid, 'unexpected compile output length: ' + source);
  return raw;
}
function verifyDecoder(limited = false) {
  run('pwsh', ['-NoProfile', '-File', path.join(root, 'check-r14.ps1'),
    '-Directory', dir, ...(limited ? ['-Limited'] : [])]);
}

// Independent BigInt interpreter for the exact expression-local proof test
// subset. It computes normal-return interval bounds from source, not emitter
// metadata, and decodes each checked arithmetic site in raw native code.
// A retained redundant guard is valid; an omitted unproved guard is not.
const I32_MIN = -2147483648n, I32_MAX = 2147483647n;
function proofOracle(source, raw) {
  const prefix = 'system limit 0 mut return ';
  if (!source.startsWith(prefix)) return null;
  const expr = source.slice(prefix.length);
  if (!/^[0-9a-z,() -]+$/.test(expr) || /generate/.test(expr)) return null;
  const tokens = expr.match(/[a-z]+|-?\d+|[(),]/g);
  if (!tokens || tokens.join('') !== expr.replace(/\s/g, '')) return null;
  if (tokens.some(t => /^[a-z]+$/.test(t) && !['read', 'add', 'sub', 'mul', 'band'].includes(t))) return null;
  let pos = 0;
  const operations = [];
  const full = () => [I32_MIN, I32_MAX];
  const min = xs => xs.reduce((a, b) => a < b ? a : b);
  const max = xs => xs.reduce((a, b) => a > b ? a : b);
  function parse() {
    const op = tokens[pos++];
    if (/^-?\d+$/.test(op)) {
      const n = BigInt(op);
      assert.ok(n >= I32_MIN && n <= I32_MAX);
      return [n, n];
    }
    assert.equal(tokens[pos++], '(');
    if (op === 'read') { assert.equal(tokens[pos++], ')'); return [-1n,255n]; }
    const a = parse();
    assert.equal(tokens[pos++], ',');
    const b = parse();
    assert.equal(tokens[pos++], ')');
    if (op === 'band') {
      const bounds = [a, b].filter(x => x[0] >= 0n).map(x => x[1]);
      return bounds.length ? [0n, min(bounds)] : full();
    }
    let lo, hi;
    if (op === 'add') [lo, hi] = [a[0] + b[0], a[1] + b[1]];
    else if (op === 'sub') [lo, hi] = [a[0] - b[1], a[1] - b[0]];
    else {
      const products = [a[0]*b[0], a[0]*b[1], a[1]*b[0], a[1]*b[1]];
      lo = min(products); hi = max(products);
    }
    const safe = lo >= I32_MIN && hi <= I32_MAX;
    operations.push({op, safe});
    return safe ? [lo, hi] : full();
  }
  parse();
  assert.equal(pos, tokens.length);
  assert.equal(raw.subarray(17, 26).toString('hex'), 'b90300000041ff5720');
  assert.equal(raw[12], 0xe9);
  assert.equal(17 + raw.readInt32LE(13), 26);
  const hex = raw.toString('hex');
  const instructions = /(?:5356574156415541ff5700415d415e5f5e5b|(?:b8|05|2d|25|69c0)[0-9a-f]{8}|0fafc2|01d0|29d0|21d0|89c2|0f80[0-9a-f]{8}|50|58|c3)/gy;
  let pc = 26, ix = 0, omitted = 0, retained = 0;
  while (pc < raw.length) {
    instructions.lastIndex = pc * 2;
    const m = instructions.exec(hex);
    assert.ok(m, 'unexpected proof fixture instruction at ' + pc + ': ' + source);
    const instr = m[0];
    pc += instr.length / 2;
    let op;
    if (instr.startsWith('05') || instr === '01d0') op = 'add';
    if (instr.startsWith('2d') || instr === '29d0') op = 'sub';
    if (instr.startsWith('69c0') || instr === '0fafc2') op = 'mul';
    if (op) {
      const proof = operations[ix++];
      assert.equal(proof?.op, op, source);
      if (raw.subarray(pc, pc+2).toString('hex') === '0f80') {
        assert.equal(pc + 6 + raw.readInt32LE(pc+2), 17, source);
        retained++;
        pc += 6;
      } else {
        assert.equal(proof.safe, true, 'unproved omitted check: ' + source);
        omitted++;
      }
    } else {
      assert.ok(!instr.startsWith('0f80'), 'detached overflow branch in proof fixture: ' + source);
    }
  }
  assert.equal(ix, operations.length, source);
  return {omitted, retained, bytes: raw.length};
}

// Independent BigInt statement/CFG witness: restrict to one main art with
// scalar locals and known builtins. It walks lexical source blocks, joins
// both arms, and widens mutable loop entry/exit. It never assumes branch
// truth or a loop invariant, even if the condition is a constant.
function flowOracle(source, raw) {
  const match = /^system limit \d+ mut art main\(\)->Int\{([\s\S]*)\}$/.exec(source);
  if (!match) return null;
  const text = match[1], tokens = text.match(/[a-z]+|-?\d+|[(){},=]/g);
  if (!tokens || tokens.join('') !== text.replace(/\s/g, '')) return null;
  let pos=0;
  const operations=[];
  const full=()=>[I32_MIN,I32_MAX];
  const min=xs=>xs.reduce((a,b)=>a<b?a:b),max=xs=>xs.reduce((a,b)=>a>b?a:b);
  function take(t) { assert.equal(tokens[pos++],t,source); }
  const clone=env=>new Map([...env].map(([k,v])=>[k,{bounds:[...v.bounds],mutable:v.mutable}]));
  const widen=env=>{for(const v of env.values()) if(v.mutable)v.bounds=full();};
  function expression(env) {
    const t=tokens[pos++];
    if (/^-?\d+$/.test(t)) { const n=BigInt(t); assert.ok(n>=I32_MIN&&n<=I32_MAX); return [n,n]; }
    if(tokens[pos]!=='(') { assert.ok(env.has(t),'unknown proof local '+t); return [...env.get(t).bounds]; }
    take('(');
    if(t==='read') { take(')'); return [-1n,255n]; }
    let a=expression(env);
    if(['write','get','abort'].includes(t)) { take(')'); return full(); }
    take(',');const b=expression(env);take(')');
    if(t==='band') {
      const bounds=[a,b].filter(x=>x[0]>=0n).map(x=>x[1]);
      return bounds.length?[0n,min(bounds)]:full();
    }
    if(t==='eq'||t==='lt') return [0n,1n];
    if(t==='shr'||t==='put') return full();
    let lo,hi;
    if(t==='add') [lo,hi]=[a[0]+b[0],a[1]+b[1]];
    else if(t==='sub') [lo,hi]=[a[0]-b[1],a[1]-b[0]];
    else {
      assert.equal(t,'mul',source);
      const products=[a[0]*b[0],a[0]*b[1],a[1]*b[0],a[1]*b[1]];
      lo=min(products); hi=max(products);
    }
    const safe=lo>=I32_MIN&&hi<=I32_MAX;
    operations.push({op:t,safe});
    return safe?[lo,hi]:full();
  }
  function block(env, root=false) {
    const declared=[];
    if(!root) take('{');
    while(pos<tokens.length && tokens[pos]!=='}' && tokens[pos]!=='return') {
      const t=tokens[pos];
      if(t==='var'||t==='bind'||t==='set') {
        pos++; const name=tokens[pos++];take('=');
        const bounds=expression(env);
        if(t==='set') { assert.ok(env.get(name)?.mutable,source);env.get(name).bounds=bounds; }
        else { assert.ok(!env.has(name),source);env.set(name,{bounds,mutable:t==='var'});declared.push(name); }
      } else if(t==='if') {
        pos++; expression(env);
        const left=clone(env),right=clone(env);
        block(left);take('else');block(right);
        for(const [name,val] of env) {
          const a=left.get(name).bounds,b=right.get(name).bounds;
          val.bounds=[min([a[0],b[0]]),max([a[1],b[1]])];
        }
      } else if(t==='while') {
        pos++;widen(env);expression(env);block(clone(env));widen(env);
      } else { expression(env); }
    }
    if(root) {take('return');expression(env);}
    else take('}');
    for(const name of declared)env.delete(name);
  }
  block(new Map(),true);assert.equal(pos,tokens.length,source);
  assert.equal(raw.subarray(17,26).toString('hex'),'b90300000041ff5720');
  assert.equal(raw[12],0xe9);assert.equal(17+raw.readInt32LE(13),26);
  const hex=raw.toString('hex');
  // Decode the same concrete instruction families used by the limited
  // emitter, including register/memory RHS forms. No byte-search guesses.
  const instrs=/(?:5356574156415541ff57(?:00|08|10|18|20)415d415e5f5e5b|b90300000041ff5720|5389c3|5689c6|5789c7|39d00f(?:85|8d)[0-9a-f]{8}|(?:e9|0f84|0f80|b8|b9)[0-9a-f]{8}|(?:05|2d|25|69c0)[0-9a-f]{8}|79[0-9a-f]{2}|4889e5|(?:8b45|8945)(?:80|88|90|98|a0|a8|b0|b8|c0|c8|d0|d8|e0|e8|f0|f8)|(?:03|2b|23|0faf)45(?:80|88|90|98|a0|a8|b0|b8|c0|c8|d0|d8|e0|e8|f0|f8)|89(?:c1|c2|d1|c3|c6|c7|d8|f0|f8)|(?:01|29|21)(?:d0|d8|f0|f8)|0faf(?:c2|c3|c6|c7)|41ffcd|41ff5720|39d0|0f94c0|0f9cc0|0fb6c0|d3e8|85c0|50|55|58|59|5b|5d|5e|5f|c3)/gy;
  let pc=26,ix=0,omitted=0,retained=0;
  const starts=new Set([17]),targets=[];
  while(pc<raw.length) {
    starts.add(pc);instrs.lastIndex=pc*2;
    const m=instrs.exec(hex);assert.ok(m,'unexpected flow fixture instruction at '+pc+': '+source);
    const ins=m[0];pc+=ins.length/2;
    let op;
    if(ins.startsWith('05')||/^(?:01(?:d0|d8|f0|f8)|0345)/.test(ins))op='add';
    if(ins.startsWith('2d')||/^(?:29(?:d0|d8|f0|f8)|2b45)/.test(ins))op='sub';
    if(ins.startsWith('69c0')||ins.startsWith('0faf'))op='mul';
    if(op) {
      const proof=operations[ix++];assert.equal(proof?.op,op,source);
      if(raw.subarray(pc,pc+2).toString('hex')==='0f80') {
        assert.equal(pc+6+raw.readInt32LE(pc+2),17,source);retained++;
        starts.add(pc);pc+=6;
      } else { assert.equal(proof.safe,true,'unproved local-flow guard omission: '+source);omitted++; }
    } else if(/^(?:e9|0f84|39d00f(?:85|8d))/.test(ins)) {
      targets.push(pc+raw.readInt32LE(pc-4));
    } else if(ins.startsWith('79')) {
      const signed=raw[pc-1]<128?raw[pc-1]:raw[pc-1]-256;
      targets.push(pc+signed);
    } else assert.ok(!ins.startsWith('0f80'),'detached flow overflow branch: '+source);
  }
  assert.equal(ix,operations.length,source);
  for(const target of targets)assert.ok(starts.has(target),'invalid flow target '+target+': '+source);
  return {omitted,retained,bytes:raw.length};
}

// Independent source-level normal-return summary witness. It matches
// decoded direct CALL target addresses to actual art definition boundaries,
// rather than trusting emitter-side summary metadata or source names alone.
function summaryOracle(source,raw) {
  const m=/^system limit \d+ mut ([\s\S]*)$/.exec(source);
  if(!m)return null;
  const text=m[1],tokens=text.match(/Int|[a-z]+|-?\d+|[(){},=:>-]/g);
  if(!tokens||tokens.join('')!==text.replace(/\s/g,''))return null;
  let pos=0,current=null,recursive=false,hasRoot=false;
  const defs=[],complete=new Map(),params=new Map(),events=[];
  const full=()=>[I32_MIN,I32_MAX];
  const min=xs=>xs.reduce((a,b)=>a<b?a:b),max=xs=>xs.reduce((a,b)=>a>b?a:b);
  const clone=env=>new Map([...env].map(([k,v])=>[k,{bounds:[...v.bounds],mutable:v.mutable}]));
  const widen=env=>{for(const v of env.values())if(v.mutable)v.bounds=full();};
  function take(t){assert.equal(tokens[pos++],t,source);}
  function expr(env){
    const t=tokens[pos++];
    if(/^-?\d+$/.test(t)){const n=BigInt(t);assert.ok(n>=I32_MIN&&n<=I32_MAX);return[n,n];}
    if(tokens[pos]!=='('){assert.ok(env.has(t),'unknown summary local '+t);return[...env.get(t).bounds];}
    take('(');const a=[];
    if(tokens[pos]!==')'){a.push(expr(env));while(tokens[pos]===','){pos++;a.push(expr(env));}}
    take(')');
    if(t==='read'){assert.equal(a.length,0,source);return[-1n,255n];}
    if(['get','write','abort','put','shr'].includes(t))return full();
    if(t==='eq'||t==='lt')return[0n,1n];
    if(t==='band'){
      const hi=a.filter(x=>x[0]>=0n).map(x=>x[1]);return hi.length?[0n,min(hi)]:full();
    }
    if(t==='add'||t==='sub'||t==='mul'){
      assert.equal(a.length,2,source);const[l,r]=a;let lo,hi;
      if(t==='add')[lo,hi]=[l[0]+r[0],l[1]+r[1]];
      else if(t==='sub')[lo,hi]=[l[0]-r[1],l[1]-r[0]];
      else{const p=[l[0]*r[0],l[0]*r[1],l[1]*r[0],l[1]*r[1]];lo=min(p);hi=max(p);}
      const safe=lo>=I32_MIN&&hi<=I32_MAX;events.push({op:t,safe});return safe?[lo,hi]:full();
    }
    assert.ok(params.has(t),'unknown art '+t);
    assert.equal(a.length,params.get(t),source);events.push({op:'call',name:t});widen(env);
    if(t===current){recursive=true;return full();}
    return complete.has(t)?[...complete.get(t)]:full();
  }
  function block(env,art=false){
    take('{');const declared=[];
    while(tokens[pos]!=='}'&&tokens[pos]!=='return'){
      const t=tokens[pos];
      if(t==='var'||t==='bind'||t==='set'){
        pos++;const name=tokens[pos++];take('=');const bounds=expr(env);
        if(t==='set'){assert.ok(env.get(name)?.mutable,source);env.get(name).bounds=bounds;}
        else{assert.ok(!env.has(name),source);env.set(name,{bounds,mutable:t==='var'});declared.push(name);}
      }else if(t==='if'){
        pos++;expr(env);const left=clone(env),right=clone(env);block(left);take('else');block(right);
        for(const[name,val]of env){const a=left.get(name).bounds,b=right.get(name).bounds;val.bounds=[min([a[0],b[0]]),max([a[1],b[1]])];}
      }else if(t==='while'){pos++;widen(env);expr(env);block(clone(env));widen(env);}
      else expr(env);
    }
    let ret=full();if(art){take('return');ret=expr(env);}take('}');
    for(const name of declared)env.delete(name);return ret;
  }
  while(tokens[pos]==='art'){
    pos++;current=tokens[pos++];recursive=false;assert.ok(!params.has(current),source);
    take('(');const env=new Map();
    if(tokens[pos]!==')'){
      do{const name=tokens[pos++];take(':');take('Int');assert.ok(!env.has(name));env.set(name,{bounds:full(),mutable:false});if(tokens[pos]!==',')break;pos++;}while(true);
    }
    take(')');take('-');take('>');take('Int');params.set(current,env.size);defs.push(current);
    const ret=block(env,true);
    if(!recursive&&complete.size<12&&(ret[0]!==I32_MIN||ret[1]!==I32_MAX))complete.set(current,ret);
  }
  current=null;
  if(tokens[pos]==='return'){pos++;expr(new Map());hasRoot=true;}
  assert.equal(pos,tokens.length,source);
  const names=hasRoot?[...defs,'!root']:defs;
  assert.ok(names.length,source);
  assert.equal(raw.subarray(17,26).toString('hex'),'b90300000041ff5720');assert.equal(raw[12],0xe9);
  const entry=17+raw.readInt32LE(13);
  const hex=raw.toString('hex');
  const instrs=/(?:5356574156415541ff57(?:00|08|10|18|20)415d415e5f5e5b|b90300000041ff5720|5389c3|5689c6|5789c7|39d00f(?:85|8d)[0-9a-f]{8}|(?:e8|e9|0f84|0f80|b8|b9)[0-9a-f]{8}|(?:05|2d|25|69c0)[0-9a-f]{8}|79[0-9a-f]{2}|4889e5|8b45(?:10|18|20|28|80|88|90|98|a0|a8|b0|b8|c0|c8|d0|d8|e0|e8|f0|f8)|8945(?:80|88|90|98|a0|a8|b0|b8|c0|c8|d0|d8|e0|e8|f0|f8)|(?:03|2b|23|0faf)45(?:80|88|90|98|a0|a8|b0|b8|c0|c8|d0|d8|e0|e8|f0|f8)|89(?:c1|c2|d1|c3|c6|c7|d8|f0|f8)|(?:01|29|21)(?:d0|d8|f0|f8)|0faf(?:c2|c3|c6|c7)|41ff(?:cd|ce|c6)|41ff5720|39d0|0f94c0|0f9cc0|0fb6c0|d3e8|85c0|c2[0-9a-f]{4}|50|55|58|59|5b|5d|5e|5f|c3)/gy;
  let pc=26,ix=0,di=0,omitted=0,retained=0,calls=0;
  const starts=new Set([17]),targets=[],callTargets=[],artPC=new Map([[names[0],26]]);
  while(pc<raw.length){
    starts.add(pc);instrs.lastIndex=pc*2;
    const m=instrs.exec(hex);assert.ok(m,'unexpected summary fixture instruction '+pc+': '+source);
    const ins=m[0];pc+=ins.length/2;let op;
    if(ins.startsWith('05')||/^(?:01(?:d0|d8|f0|f8)|0345)/.test(ins))op='add';
    if(ins.startsWith('2d')||/^(?:29(?:d0|d8|f0|f8)|2b45)/.test(ins))op='sub';
    if(ins.startsWith('69c0')||ins.startsWith('0faf'))op='mul';
    if(op){
      const proof=events[ix++];assert.equal(proof?.op,op,source);
      if(raw.subarray(pc,pc+2).toString('hex')==='0f80'){
        assert.equal(pc+6+raw.readInt32LE(pc+2),17,source);retained++;starts.add(pc);pc+=6;
      }else{assert.equal(proof.safe,true,'unproved summary guard omission: '+source);omitted++;}
    }else if(ins.startsWith('e8')){
      const call=events[ix++];assert.equal(call?.op,'call',source);
      callTargets.push([call.name,pc+raw.readInt32LE(pc-4)]);calls++;
    }else if(/^(?:e9|0f84|39d00f(?:85|8d))/.test(ins))targets.push(pc+raw.readInt32LE(pc-4));
    else if(ins.startsWith('79')){const d=raw[pc-1]<128?raw[pc-1]:raw[pc-1]-256;targets.push(pc+d);}
    else if(ins==='c3'||ins.startsWith('c2')){
      di++;if(di<names.length)artPC.set(names[di],pc);
    }else assert.ok(!ins.startsWith('0f80'),'detached summary overflow branch: '+source);
  }
  assert.equal(di,names.length,source);assert.equal(ix,events.length,source);
  assert.equal(entry,artPC.get(hasRoot?'!root':'main'),source);
  for(const t of targets)assert.ok(starts.has(t),'invalid branch target '+t+': '+source);
  for(const[name,target]of callTargets)assert.equal(target,artPC.get(name),'wrong direct call target for '+name+': '+source);
  return {omitted,retained,bytes:raw.length,calls};
}

// Independent source control-flow witness, keeping origin information on
// direct scalar atoms and normal reachability on paths. No branch condition
// is re-evaluated and no user call is assumed nonreturning.
function edgeOracle(source,raw) {
  const m=/^system limit \d+ mut ([\s\S]*)$/.exec(source);
  if(!m)return null;
  const text=m[1],tokens=text.match(/Int|[a-z]+|-?\d+|[(){},=:>-]/g);
  if(!tokens||tokens.join('')!==text.replace(/\s/g,''))return null;
  let pos=0,current=null,recursive=false,hasRoot=false;
  const defs=[],complete=new Map(),params=new Map(),events=[];
  const full=()=>[I32_MIN,I32_MAX];
  const min=xs=>xs.reduce((a,b)=>a<b?a:b),max=xs=>xs.reduce((a,b)=>a>b?a:b);
  const unknown=()=>({bounds:full(),origin:null});
  function clone(st){return{reachable:st.reachable,env:new Map([...st.env].map(([k,v])=>[k,{bounds:[...v.bounds],mutable:v.mutable,local:v.local}]))};}
  function widen(st,all=false){for(const v of st.env.values())if(all||v.mutable)v.bounds=full();}
  function take(t){assert.equal(tokens[pos++],t,source);}
  function expr(st){
    const t=tokens[pos++];
    if(/^-?\d+$/.test(t)){const n=BigInt(t);assert.ok(n>=I32_MIN&&n<=I32_MAX);return{bounds:[n,n],origin:{kind:'literal',value:n}};}
    if(tokens[pos]!=='('){assert.ok(st.env.has(t),'unknown edge local '+t);const v=st.env.get(t);return{bounds:[...v.bounds],origin:v.local?{kind:'local',name:t}:null};}
    take('(');const a=[];
    if(tokens[pos]!==')'){a.push(expr(st));while(tokens[pos]===','){pos++;a.push(expr(st));}}
    take(')');
    if(t==='read'){assert.equal(a.length,0,source);return{bounds:[-1n,255n],origin:null};}
    if(t==='abort'){st.reachable=false;return unknown();}
    if(['get','write','put','shr'].includes(t))return unknown();
    if(t==='eq'||t==='lt'){
      let origin=null;
      if(t==='lt'){
        if(a[0].origin?.kind==='local'&&a[1].origin?.kind==='literal')origin={kind:'compare',name:a[0].origin.name,k:a[1].origin.value,orientation:1};
        if(a[0].origin?.kind==='literal'&&a[1].origin?.kind==='local')origin={kind:'compare',name:a[1].origin.name,k:a[0].origin.value,orientation:2};
      }
      return{bounds:[0n,1n],origin};
    }
    if(t==='band'){const hi=a.map(x=>x.bounds).filter(x=>x[0]>=0n).map(x=>x[1]);return{bounds:hi.length?[0n,min(hi)]:full(),origin:null};}
    if(t==='add'||t==='sub'||t==='mul'){
      assert.equal(a.length,2,source);const[l,r]=a.map(x=>x.bounds);let lo,hi;
      if(t==='add')[lo,hi]=[l[0]+r[0],l[1]+r[1]];
      else if(t==='sub')[lo,hi]=[l[0]-r[1],l[1]-r[0]];
      else{const p=[l[0]*r[0],l[0]*r[1],l[1]*r[0],l[1]*r[1]];lo=min(p);hi=max(p);}
      const safe=lo>=I32_MIN&&hi<=I32_MAX;events.push({op:t,safe:safe&&st.reachable});
      return{bounds:safe?[lo,hi]:full(),origin:null};
    }
    assert.ok(params.has(t),'unknown art '+t);assert.equal(a.length,params.get(t),source);
    events.push({op:'call',name:t});widen(st);
    if(t===current){recursive=true;return unknown();}
    return{bounds:complete.has(t)?[...complete.get(t)]:full(),origin:null};
  }
  function refine(st,origin,truth){
    if(!st.reachable||origin?.kind!=='compare')return;
    const v=st.env.get(origin.name);assert.ok(v?.local,source);
    let [lo,hi]=v.bounds;const k=origin.k;
    if(origin.orientation===1){
      if(truth)hi=min([hi,k-1n]);else lo=max([lo,k]);
    }else{
      if(truth)lo=max([lo,k+1n]);else hi=min([hi,k]);
    }
    if(lo>hi){st.reachable=false;widen(st,true);}
    else v.bounds=[lo,hi];
  }
  function join(st,a,b){
    st.reachable=a.reachable||b.reachable;
    for(const[name,v]of st.env){
      if(a.reachable&&b.reachable){const l=a.env.get(name).bounds,r=b.env.get(name).bounds;v.bounds=[min([l[0],r[0]]),max([l[1],r[1]])];}
      else if(a.reachable)v.bounds=[...a.env.get(name).bounds];
      else if(b.reachable)v.bounds=[...b.env.get(name).bounds];
      else v.bounds=full();
    }
  }
  function block(st,art=false,depth=0){
    take('{');const declared=[];
    while(tokens[pos]!=='}'&&tokens[pos]!=='return'){
      const t=tokens[pos];
      if(t==='var'||t==='bind'||t==='set'){
        pos++;const name=tokens[pos++];take('=');const bounds=expr(st).bounds;
        if(t==='set'){assert.ok(st.env.get(name)?.mutable,source);st.env.get(name).bounds=bounds;}
        else{assert.ok(!st.env.has(name),source);st.env.set(name,{bounds,mutable:t==='var',local:true});declared.push(name);}
      }else if(t==='if'){
        pos++;const origin=expr(st).origin;const left=clone(st),right=clone(st);
        if(depth<2){refine(left,origin,true);refine(right,origin,false);}
        else{widen(left,true);widen(right,true);left.reachable=right.reachable=true;}
        block(left,false,depth+1);take('else');block(right,false,depth+1);
        if(depth<2)join(st,left,right);else{widen(st,true);st.reachable=true;}
      }else if(t==='while'){
        pos++;widen(st);expr(st);block(clone(st),false,depth);widen(st,true);st.reachable=true;
      }else expr(st);
    }
    let ret=full();if(art){take('return');ret=expr(st).bounds;}take('}');
    for(const name of declared)st.env.delete(name);return ret;
  }
  while(tokens[pos]==='art'){
    pos++;current=tokens[pos++];recursive=false;assert.ok(!params.has(current),source);
    take('(');const st={reachable:true,env:new Map()};
    if(tokens[pos]!==')'){
      do{const name=tokens[pos++];take(':');take('Int');assert.ok(!st.env.has(name));st.env.set(name,{bounds:full(),mutable:false,local:false});if(tokens[pos]!==',')break;pos++;}while(true);
    }
    take(')');take('-');take('>');take('Int');params.set(current,st.env.size);defs.push(current);
    const ret=block(st,true);
    if(st.reachable&&!recursive&&complete.size<12&&(ret[0]!==I32_MIN||ret[1]!==I32_MAX))complete.set(current,ret);
  }
  current=null;
  if(tokens[pos]==='return'){pos++;expr({reachable:true,env:new Map()});hasRoot=true;}
  assert.equal(pos,tokens.length,source);
  const names=hasRoot?[...defs,'!root']:defs;
  assert.ok(names.length,source);
  assert.equal(raw.subarray(17,26).toString('hex'),'b90300000041ff5720');assert.equal(raw[12],0xe9);
  const entry=17+raw.readInt32LE(13);
  const hex=raw.toString('hex');
  const instrs=/(?:5356574156415541ff57(?:00|08|10|18|20)415d415e5f5e5b|b90300000041ff5720|5389c3|5689c6|5789c7|39d00f(?:85|8d)[0-9a-f]{8}|(?:e8|e9|0f84|0f80|b8|b9)[0-9a-f]{8}|(?:05|2d|25|69c0)[0-9a-f]{8}|79[0-9a-f]{2}|4889e5|8b45(?:10|18|20|28|80|88|90|98|a0|a8|b0|b8|c0|c8|d0|d8|e0|e8|f0|f8)|8945(?:80|88|90|98|a0|a8|b0|b8|c0|c8|d0|d8|e0|e8|f0|f8)|(?:03|2b|23|0faf)45(?:80|88|90|98|a0|a8|b0|b8|c0|c8|d0|d8|e0|e8|f0|f8)|89(?:c1|c2|d1|c3|c6|c7|d8|f0|f8)|(?:01|29|21)(?:d0|d8|f0|f8)|0faf(?:c2|c3|c6|c7)|41ff(?:cd|ce|c6)|41ff5720|39d0|0f94c0|0f9cc0|0fb6c0|d3e8|85c0|c2[0-9a-f]{4}|50|55|58|59|5b|5d|5e|5f|c3)/gy;
  let pc=26,ix=0,di=0,omitted=0,retained=0,calls=0;
  const starts=new Set([17]),targets=[],callTargets=[],artPC=new Map([[names[0],26]]);
  while(pc<raw.length){
    starts.add(pc);instrs.lastIndex=pc*2;
    const m=instrs.exec(hex);assert.ok(m,'unexpected edge fixture instruction '+pc+': '+source);
    const ins=m[0];pc+=ins.length/2;let op;
    if(ins.startsWith('05')||/^(?:01(?:d0|d8|f0|f8)|0345)/.test(ins))op='add';
    if(ins.startsWith('2d')||/^(?:29(?:d0|d8|f0|f8)|2b45)/.test(ins))op='sub';
    if(ins.startsWith('69c0')||ins.startsWith('0faf'))op='mul';
    if(op){
      const proof=events[ix++];assert.equal(proof?.op,op,source);
      if(raw.subarray(pc,pc+2).toString('hex')==='0f80'){
        assert.equal(pc+6+raw.readInt32LE(pc+2),17,source);retained++;starts.add(pc);pc+=6;
      }else{assert.equal(proof.safe,true,'unproved edge guard omission: '+source);omitted++;}
    }else if(ins.startsWith('e8')){
      const call=events[ix++];assert.equal(call?.op,'call',source);
      callTargets.push([call.name,pc+raw.readInt32LE(pc-4)]);calls++;
    }else if(/^(?:e9|0f84|39d00f(?:85|8d))/.test(ins))targets.push(pc+raw.readInt32LE(pc-4));
    else if(ins.startsWith('79')){const d=raw[pc-1]<128?raw[pc-1]:raw[pc-1]-256;targets.push(pc+d);}
    else if(ins==='c3'||ins.startsWith('c2')){
      di++;if(di<names.length)artPC.set(names[di],pc);
    }else assert.ok(!ins.startsWith('0f80'),'detached edge overflow branch: '+source);
  }
  assert.equal(di,names.length,source);assert.equal(ix,events.length,source);
  assert.equal(entry,artPC.get(hasRoot?'!root':'main'),source);
  for(const t of targets)assert.ok(starts.has(t),'invalid branch target '+t+': '+source);
  for(const[name,target]of callTargets)assert.equal(target,artPC.get(name),'wrong direct call target for '+name+': '+source);
  return {omitted,retained,bytes:raw.length,calls};
}
try {
  const stages = [1, 2, 3].map(n => ({
    bin: path.join(dir, 'stage' + n + '.bin'), exe: path.join(dir, 'stage' + n + '.exe'),
  }));
  run(process.execPath, [path.join(root, 'seed.js'), compiler, stages[0].bin]);
  build(stages[0].bin, stages[0].exe);
  for (let i = 1; i < stages.length; i++) {
    fs.writeFileSync(stages[i].bin, compile(stages[i - 1].exe, compilerSource));
    build(stages[i].bin, stages[i].exe);
  }
  assert.deepEqual(fs.readFileSync(stages[1].bin), fs.readFileSync(stages[2].bin));
  assert.deepEqual(fs.readFileSync(stages[1].exe), fs.readFileSync(stages[2].exe));
  console.log('Mutable-local emitter stage2 == stage3 raw / PE:',
    hash(fs.readFileSync(stages[2].bin)), hash(fs.readFileSync(stages[2].exe)));
  verifyDecoder();
  run('pwsh', ['-NoProfile', '-File', path.join(root, 'check-r14-controls.ps1'), '-Directory', dir]);

  const cases = require('./fixtures/mut.json');
  // Verify existing scope/type/loop/classic regression manifests as well as the
  // opt-in feature. These are trusted fixtures, not arbitrary submitted source.
  const suites = [
    ['mut', cases],
    ['immediate', require('./fixtures/immediate.json')],
    ['local-rhs', require('./fixtures/local-rhs.json')],
    ['overflow-trap', require('./fixtures/overflow-trap.json')],
    ['dialect-aliases', require('./fixtures/dialect-aliases.json')],
    ['compare-branch', require('./fixtures/compare-branch.json')],
    ['register-cache', require('./fixtures/register-cache.json')],
    ['expression-range', require('./fixtures/expression-range.json')],
    ['local-flow', require('./fixtures/local-flow.json')],
    ['art-summary', require('./fixtures/art-summary.json')],
    ['condition-flow', require('./fixtures/condition-flow.json')],
    ...['locals', 'loops', 'results', 'classic'].map(name => [name, require('./fixtures/' + name + '.json')]),
  ];
  let total = 0;
  let aliasPairs = 0;
  let proofCases = 0, omittedGuards = 0, retainedGuards = 0, proofBytes = 0;
  let flowCases=0,flowOmitted=0,flowRetained=0,flowBytes=0;
  let summaryCases=0,summaryOmitted=0,summaryRetained=0,summaryBytes=0,summaryCalls=0;
  let edgeCases=0,edgeOmitted=0,edgeRetained=0,edgeBytes=0,edgeCalls=0;
  for (const [suite, items] of suites) {
    for (const [i, item] of items.entries()) {
      const label = suite + ' ' + (i + 1);
      const outputs = stages.slice(1).map(stage => compile(stage.exe, item.source, Boolean(item.invalid)));
      assert.deepEqual(outputs[0], outputs[1], label);
      // Same grammar and emitter: check every existing mutable-profile
      // fixture's equivalent themed spelling in both self-hosted stages.
      if (suite !== 'dialect-aliases' && /\b(var|set)\b/.test(item.source)) {
        const themed = item.source.replace(/\bvar\b/g, 'vessel').replace(/\bset\b/g, 'alter');
        const themedOutputs = stages.slice(1).map(stage => compile(stage.exe, themed, Boolean(item.invalid)));
        assert.deepEqual(themedOutputs, outputs, label + ' themed alias raw parity');
        aliasPairs++;
      }
      if (item.equivalent) {
        const equivalent = stages.slice(1).map(stage => compile(stage.exe, item.equivalent, Boolean(item.invalid)));
        assert.deepEqual(equivalent, outputs, label + ' explicit equivalent raw parity');
        aliasPairs++;
      }
      if (!item.invalid) {
        if (suite === 'expression-range') {
          const proof = proofOracle(item.source, outputs[1]);
          if (proof) {
            proofCases++; omittedGuards += proof.omitted;
            retainedGuards += proof.retained; proofBytes += proof.bytes;
          }
        }
        if (suite === 'local-flow') {
          const proof=flowOracle(item.source,outputs[1]);
          if(proof) {
            flowCases++;flowOmitted+=proof.omitted;
            flowRetained+=proof.retained;flowBytes+=proof.bytes;
          }
        }
        if(suite==='art-summary') {
          const proof=summaryOracle(item.source,outputs[1]);
          if(proof){summaryCases++;summaryOmitted+=proof.omitted;summaryRetained+=proof.retained;summaryBytes+=proof.bytes;summaryCalls+=proof.calls;}
        }
        if(suite==='condition-flow') {
          const proof=edgeOracle(item.source,outputs[1]);
          if(proof){edgeCases++;edgeOmitted+=proof.omitted;edgeRetained+=proof.retained;edgeBytes+=proof.bytes;edgeCalls+=proof.calls;}
        }
        if (item.bytes) assert.ok(outputs[1].includes(Buffer.from(item.bytes, 'hex')), label);
        if (item.absent) assert.ok(!outputs[1].includes(Buffer.from(item.absent, 'hex')), label);
        const bin = path.join(dir, suite + '-case' + i + '.bin');
        const exe = path.join(dir, suite + '-case' + i + '.exe');
        fs.writeFileSync(bin, outputs[1]);
        build(bin, exe);
        const actual = run(exe, [], Buffer.from(item.input || '', 'hex'), item.status);
        assert.equal(actual.toString('hex'), item.output, label);
        if(item.readError){
          // A write-only file descriptor inherited as stdin causes a real
          // Windows ReadFile error, not the closed-pipe/EOF normal path.
          const fd=fs.openSync(path.join(dir,'write-only-stdin'),'w');
          try {
            const result=spawnSync(exe,[],{cwd:dir,stdio:[fd,'pipe','pipe'],windowsHide:true,timeout:120000,maxBuffer:16*1024*1024});
            if(result.error)throw result.error;
            assert.equal(result.status|0,3,'non-EOF read failure must abort before proved arithmetic');
            assert.equal(result.stdout.toString('hex'),'41','prior output survives read failure');
            assert.equal(result.stderr.length,0);
            console.log('ReadByte non-EOF write-only stdin error: status3, prior output 41');
          }finally{fs.closeSync(fd);}
        }
      }
      total++;
    }
    console.log('Mutable-local qualification', suite + ':', items.length + '/' + items.length, 'passed');
  }

  console.log('Themed mutable aliases: ' + aliasPairs + '/' + aliasPairs + ' stage2/stage3 raw parity pairs passed');
  assert.ok(proofCases > 30 && omittedGuards > 10 && retainedGuards > 10);
  console.log('Expression proof oracle:', proofCases + '/' + proofCases,
    'omitted JO=' + omittedGuards, 'retained JO=' + retainedGuards,
    'raw candidate bytes=' + proofBytes, 'omitted guard bytes=' + (6*omittedGuards));

  assert.ok(flowCases > 15 && flowOmitted > 10 && flowRetained > 5);
  console.log('Local-state proof oracle:', flowCases + '/' + flowCases,
    'omitted JO=' + flowOmitted,'retained JO=' + flowRetained,
    'raw candidate bytes=' + flowBytes,'omitted guard bytes=' + (6*flowOmitted));

  assert.ok(summaryCases > 18 && summaryOmitted > 8 && summaryRetained > 8 && summaryCalls > 10);
  console.log('Art-summary proof oracle:',summaryCases+'/'+summaryCases,
    'omitted JO='+summaryOmitted,'retained JO='+summaryRetained,
    'raw candidate bytes='+summaryBytes,'exact direct call targets='+summaryCalls);

  assert.ok(edgeCases > 25 && edgeOmitted > 10 && edgeRetained > 10 && edgeCalls > 15);
  console.log('Condition-path proof oracle:',edgeCases+'/'+edgeCases,
    'omitted JO='+edgeOmitted,'retained JO='+edgeRetained,
    'raw candidate bytes='+edgeBytes,'exact direct call targets='+edgeCalls);

  // Strict decoder: existing -Limited fixture convention checks exactly two
  // ticks, the limited header, and all four service wrappers. The new fixture
  // also contains a store to the first verified live negative frame slot.
  const limited = require('./fixtures/register-cache.json').find(item => item.cacheStore);
  for (const n of [2, 3]) {
    fs.writeFileSync(path.join(dir, 'loops12-stage' + n + '.bin'),
      compile(stages[n - 1].exe, limited.source));
  }
  verifyDecoder(true);
  const stage2 = path.join(dir, 'loops12-stage2.bin');
  const original = fs.readFileSync(stage2);
  const store = original.indexOf(Buffer.from('8945e0', 'hex'));
  assert.ok(store >= 0, 'expected fourth mutable slot spill store');
  // These are inert byte buffers, never packaged or executed. Reject a
  // nonnegative and an unaligned RBP store displacement.
  try {
    for (const bad of [0x00, 0xf9]) {
      const bytes = Buffer.from(original);
      bytes[store + 2] = bad;
      fs.writeFileSync(stage2, bytes);
      const result = execute('pwsh', ['-NoProfile', '-File', path.join(root, 'check-r14.ps1'),
        '-Directory', dir, '-Limited']);
      assert.notEqual(result.status, 0, 'decoder accepted invalid store displacement');
      assert.match(String(result.stderr), /unsupported, truncated or unguarded instruction/);
    }
  } finally { fs.writeFileSync(stage2, original); }
  verifyDecoder(true);

  // Exercise the same two-tick/four-service decoder boundary with a direct
  // arithmetic memory operand in the limited profile. Keep these mutations
  // inert; aligned negative frame slots are the only new decoded addresses.
  const localLimited = require('./fixtures/register-cache.json').find(item => item.cacheMemory);
  for (const n of [2, 3]) {
    fs.writeFileSync(path.join(dir, 'loops12-stage' + n + '.bin'),
      compile(stages[n - 1].exe, localLimited.source));
  }
  verifyDecoder(true);
  const localRaw = fs.readFileSync(stage2);
  const memory = localRaw.indexOf(Buffer.from('0345d8', 'hex'));
  assert.ok(memory >= 0, 'expected direct RHS local load');
  try {
    for (const bad of [0x00, 0xf9]) {
      const bytes = Buffer.from(localRaw);
      bytes[memory + 2] = bad;
      fs.writeFileSync(stage2, bytes);
      const result = execute('pwsh', ['-NoProfile', '-File', path.join(root, 'check-r14.ps1'),
        '-Directory', dir, '-Limited']);
      assert.notEqual(result.status, 0, 'decoder accepted invalid arithmetic memory displacement');
      assert.match(String(result.stderr), /unsupported, truncated or unguarded instruction/);
    }
  } finally { fs.writeFileSync(stage2, localRaw); }
  verifyDecoder(true);

  // JO must immediately follow the checked memory arithmetic and may target
  // only the single full status-3 trap. Never execute any of these mutations.
  const jo = memory + 3;
  assert.equal(localRaw.subarray(jo, jo + 2).toString('hex'), '0f80');
  assert.equal(jo + 6 + localRaw.readInt32LE(jo + 2), 17);
  assert.equal(localRaw.subarray(17, 26).toString('hex'), 'b90300000041ff5720');
  assert.equal(localRaw[12], 0xe9);
  assert.ok(17 + localRaw.readInt32LE(13) >= 26);
  try {
    for (const [mutate, reason] of [
      [bytes => bytes.writeInt32LE(0 - (jo + 6), jo + 2), /invalid overflow target/],
      [bytes => bytes.writeInt32LE(22 - (jo + 6), jo + 2), /invalid overflow target/],
      [bytes => { bytes[18] = 4; }, /cache instruction requires mutable profile/],
      [bytes => bytes.writeInt32LE(0, 13), /invalid overflow entry target/],
    ]) {
      const bytes = Buffer.from(localRaw);
      mutate(bytes);
      fs.writeFileSync(stage2, bytes);
      const result = execute('pwsh', ['-NoProfile', '-File', path.join(root, 'check-r14.ps1'),
        '-Directory', dir, '-Limited']);
      assert.notEqual(result.status, 0, 'decoder accepted invalid shared overflow control');
      assert.match(String(result.stderr), reason);
    }
  } finally { fs.writeFileSync(stage2, localRaw); }
  verifyDecoder(true);
  // A direct conditional branch and its compare must be one decoded group.
  // Mutations remain inert and must never be packaged or executed.
  const branchLimited = require('./fixtures/compare-branch.json').find(item => item.branchLimited);
  for (const n of [2, 3]) {
    fs.writeFileSync(path.join(dir, 'loops12-stage' + n + '.bin'),
      compile(stages[n - 1].exe, branchLimited.source));
  }
  verifyDecoder(true);
  const branchRaw = fs.readFileSync(stage2);
  const eqBranch = branchRaw.indexOf(Buffer.from('39d00f85', 'hex'));
  const ltBranch = branchRaw.indexOf(Buffer.from('39d00f8d', 'hex'));
  assert.ok(eqBranch >= 0 && ltBranch >= 0, 'expected direct equality and signed compare branches');
  try {
    for (const [mutate, reason] of [
      [bytes => { bytes[eqBranch + 1] = 0xc0; }, /unsupported, truncated or unguarded instruction/],
      [bytes => { bytes[eqBranch + 3] = 0x86; }, /unsupported, truncated or unguarded instruction/],
      [bytes => bytes.writeInt32LE((ltBranch + 2) - (eqBranch + 8), eqBranch + 4), /invalid branch or call target/],
      [bytes => bytes.writeInt32LE((ltBranch + 1) - (eqBranch + 8), eqBranch + 4), /invalid branch or call target/],
    ]) {
      const bytes = Buffer.from(branchRaw);
      mutate(bytes);
      fs.writeFileSync(stage2, bytes);
      const result = execute('pwsh', ['-NoProfile', '-File', path.join(root, 'check-r14.ps1'),
        '-Directory', dir, '-Limited']);
      assert.notEqual(result.status, 0, 'decoder accepted invalid compare branch');
      assert.match(String(result.stderr), reason);
    }
  } finally { fs.writeFileSync(stage2, branchRaw); }
  verifyDecoder(true);
  // Cache declarations and returning services are indivisible. Exact
  // full-width saves/restores cover all three cache registers, including
  // live caches owned by callers, even if the callee has no local caches.
  const cacheLimited = require('./fixtures/register-cache.json').find(item => item.cacheLimited);
  for (const n of [2, 3]) {
    fs.writeFileSync(path.join(dir, 'loops12-stage' + n + '.bin'),
      compile(stages[n - 1].exe, cacheLimited.source));
  }
  verifyDecoder(true);
  const cacheRaw = fs.readFileSync(stage2);
  const wrapper = Buffer.from('5356574156415541ff5700415d415e5f5e5b', 'hex');
  const site = cacheRaw.indexOf(wrapper);
  const declaration = cacheRaw.indexOf(Buffer.from('5389c3', 'hex'));
  const arithmetic = cacheRaw.indexOf(Buffer.from('01f8', 'hex'));
  const branch = cacheRaw.indexOf(Buffer.from('39d00f85', 'hex'));
  assert.ok(site >= 0 && declaration >= 0 && arithmetic >= 0 && branch >= 0,
    'expected cache declaration, checked register arithmetic, guarded service and branch');
  assert.equal(cacheRaw.subarray(arithmetic + 2, arithmetic + 4).toString('hex'), '0f80');
  try {
    for (const [mutate, reason] of [
      [bytes => { bytes[site] = 0x52; }, /unsupported, truncated or unguarded instruction/],
      [bytes => { bytes[site + wrapper.length - 1] = 0x5a; }, /unsupported, truncated or unguarded instruction/],
      [bytes => { bytes[declaration + 2] = 0xc6; }, /unsupported, truncated or unguarded instruction/],
      [bytes => { bytes[arithmetic + 1] = 0xd9; }, /unsupported, truncated or unguarded instruction/],
      [bytes => bytes.writeInt32LE((site + 1) - (branch + 8), branch + 4), /invalid branch or call target/],
      [bytes => bytes.writeInt32LE((declaration + 1) - (branch + 8), branch + 4), /invalid branch or call target/],
    ]) {
      const bytes = Buffer.from(cacheRaw);
      mutate(bytes);
      fs.writeFileSync(stage2, bytes);
      const result = execute('pwsh', ['-NoProfile', '-File', path.join(root, 'check-r14.ps1'),
        '-Directory', dir, '-Limited']);
      assert.notEqual(result.status, 0, 'decoder accepted invalid cache control');
      assert.match(String(result.stderr), reason);
    }
  } finally { fs.writeFileSync(stage2, cacheRaw); }
  verifyDecoder(true);
  // Explicit abort is the historical one-argument service20 form. It
  // has the same exact full save/restore group, although it never returns.
  const abortLimited = require('./fixtures/register-cache.json').find(item => item.cacheAbortLimited);
  for (const n of [2, 3]) {
    fs.writeFileSync(path.join(dir, 'loops12-stage' + n + '.bin'),
      compile(stages[n - 1].exe, abortLimited.source));
  }
  verifyDecoder(true);
  const abortRaw = fs.readFileSync(stage2);
  const abortWrapper = Buffer.from('5356574156415541ff5720415d415e5f5e5b', 'hex');
  const abortSite = abortRaw.indexOf(abortWrapper);
  assert.ok(abortSite >= 0, 'expected full explicit abort wrapper');
  try {
    const bytes = Buffer.from(abortRaw);
    bytes[abortSite + abortWrapper.length - 1] = 0x5a;
    fs.writeFileSync(stage2, bytes);
    const result = execute('pwsh', ['-NoProfile', '-File', path.join(root, 'check-r14.ps1'),
      '-Directory', dir, '-Limited']);
    assert.notEqual(result.status, 0, 'decoder accepted malformed explicit abort wrapper');
    assert.match(String(result.stderr), /unsupported, truncated or unguarded instruction/);
  } finally { fs.writeFileSync(stage2, abortRaw); }
  verifyDecoder(true);
  console.log('Mutable-local total:', total + '/' + total,
    'fixtures, strict decoder, limited wrappers and all inert controls passed');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
