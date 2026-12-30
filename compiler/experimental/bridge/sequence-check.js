'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {createHash}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {decode,decodeSequence}=require('./hosted');
const stack=require('./stack-check');
const {snapshot,validateSnapshot}=require('./walk-check').helpers;
const {oracle:one}=require('./accumulate-check');
const execute=require('./snapshot-witness');
const digest=b=>createHash('sha256').update(b).digest('hex');
const budgets=[0,1,2,3,4,9,10,11,12,255,256];

// Compose the spelling oracle at the already loaded lookahead. Its
// initial free read represents that same byte (or EOF), not a new bump.
function oracle(data,error,fuel,literal=false) {
  let at=0,c,token,value=0;
  const words=[];
  function scan() {
    const [fault,state]=one(data.subarray(at),error,fuel);
    if (fault) throw fault;
    at+=state.readInt32LE(4)-1;
    c=state.readInt32LE();
    token=state.readInt32LE(16);
    fuel=state.readInt32LE(12);
  }
  function digits() {
    const negative=token===45;
    if (negative) scan();
    if (token!==0) throw 2;
    let magnitude=0;
    while (c>=48 && c<=57) {
      if (!fuel) throw 6;
      fuel--;
      magnitude=magnitude*10+c-48;
      if (magnitude>(negative ? 2147483648 : 2147483647)) throw 2;
      if (++at===data.length && error) throw 3;
      c=data[at]??-1;
    }
    value=negative ? -magnitude : magnitude;
  }
  try {
    const result=literal==='result' || literal==='result-short';
    const init=result || literal==='init' || literal==='init-short';
    const localPredicate=init || literal==='lookup' || literal==='lookup-short';
    const outer=localPredicate || literal==='outer' || literal==='outer-short';
    const dual=outer || literal==='dual' || literal==='dual-short';
    const arms=dual || literal==='arms' || literal==='arms-short';
    const choice=arms || literal==='choice' || literal==='choice-short';
    const typed=choice || literal==='typed' || literal==='typed-short';
    if (typed || literal==='nested' || literal==='nested-short') {
      const out=[];
      let mismatch=false;
      function append(...bytes) {
        if (out.length+bytes.length>(outer ? (literal==='outer-short' || literal==='lookup-short' || literal==='init-short' || literal==='result-short'?194:195) : dual ? (literal==='dual-short'?169:170) : arms ? (literal==='arms-short'?159:160) : choice ? (literal==='choice-short'?233:234) : literal==='typed-short' ? 67 : literal==='nested-short' ? 73 : 74)) throw 2;
        out.push(...bytes);
      }
      let load;
      function expression(depth) {
        if (token===0 || token===45) {
          digits();
          const imm=Buffer.alloc(4);
          imm.writeInt32LE(value);
          append(184,...imm);
          scan();
          return;
        }
        if (!localPredicate && depth>=2) throw 2;
        const op=token;
        scan();
        if (localPredicate && token!==40) return load(op);
        if (depth>=2 || token!==40) throw 2;
        scan();
        const opcode={1412:'01d0',20386:'29d0',14252:'0fafc2'}[op];
        const compare=typed && (op===433 || op===660);
        if (!opcode && !compare) throw 2;
        // numarg records Bool operands but the pinned system return
        // guard defers rejection until the whole expression is parsed.
        if (expression(depth+1)) mismatch=true;
        if (token!==44) throw 2;
        scan();
        append(80);
        if (expression(depth+1)) mismatch=true;
        const tail=compare ? (op===433?'39d00f94c00fb6c0':'39d00f9cc00fb6c0') :
          opcode+'7109b90300000041ff5720';
        append(...Buffer.from('89c258'+tail,'hex'));
        if (token!==41) throw 2;
        scan();
        return compare;
      }
      scan();
      if (choice) {
        const take=t=>{ if (token!==t) throw 2; scan(); };
        const tick=()=>{ if (!fuel) throw 6; fuel--; };
        const number=()=>{
          digits();
          const imm=Buffer.alloc(4);
          imm.writeInt32LE(value);
          append(184,...imm);
          scan();
        };
        const names=[];
        function lookup(name) {
          for (let i=names.length-1;i>=0;i--) {
            tick();
            if (names[i]===name) return i;
          }
          return -1;
        }
        function reference() {
          const name=token;
          if (name<=256) throw 2;
          scan();
          load(name);
        }
        load=name=>{
          const index=lookup(name);
          if (index<0) throw 2;
          append(139,69,256-8*(index+1));
        };
        function declaration() {
          const i=names.length;
          take(75460);
          const name=token;
          // stmt checks lookahead before rejecting a reserved name.
          while ([9,10,13,32].includes(c)) {
            tick();
            if (++at===data.length && error) throw 3;
            c=data[at]??-1;
          }
          if (name<=256 || c!==61 || [550,24389253,609900366].includes(name)) throw 2;
          if (i>=2 || lookup(name)>=0) throw 2;
          scan();
          take(61);
          // The pending name is absent until scalar() succeeds.
          if (init) {
            if (expression(0)) throw 2;
          } else if (dual && token!==0 && token!==45) reference();
          else number();
          if (!i) append(85,72,137,229);
          append(80);
          names.push(name);
        }
        function sum() {
          take(1412);
          take(40);
          reference();
          take(44);
          append(80);
          if (dual) reference();
          else number();
          append(...Buffer.from('89c25801d07109b90300000041ff5720','hex'));
          take(41);
        }
        function leave() {
          // Each live slot incurs a leave tick at the end of its scope.
          while (names.length) {
            tick();
            append(89);
            names.pop();
          }
          append(93);
        }
        function arm() {
          take(123);
          if (outer) {
            let count=0;
            while (token===1412) {
              tick();
              if (++count>2) throw 2;
              sum();
            }
            if (!count) throw 2;
          } else if (arms) {
            declaration();
            if (dual) declaration();
            sum();
            leave();
          } else if (expression(0)) throw 2;
          take(125);
        }
        if (outer) {
          while (token===75460) {
            tick();
            declaration();
          }
          if (!names.length) throw 2;
        }
        take(550);
        if (!expression(0)) throw 2;
        append(133,192,15,132,0,0,0,0);
        const yes=out.length;
        arm();
        append(233,0,0,0,0);
        const no=out.length;
        // Even maximum displacements fit in a single low byte.
        out[yes-4]=no-yes;
        take(176997);
        arm();
        out[no-4]=out.length-no;
        take(609900366);
        if (outer) {
          if (result) {
            if (expression(0)) throw 2;
          } else reference();
          leave();
        } else number();
      } else expression(0);
      if (mismatch || token!==-1) throw 2;
      return {status:0,bytes:Buffer.from(out)};
    }
    if (literal) {
      scan();
      const arith=literal==='arith' || literal==='arith-short';
      const op=token;
      if (arith) {
        scan();
        if (token!==40) throw 2;
        scan();
        if (![1412,20386,14252].includes(op)) throw 2;
      }
      digits();
      const pair=arith || literal==='pair' || literal==='pair-short';
      const bytes=Buffer.alloc(pair ? 11 : 5);
      bytes[0]=184;
      bytes.writeInt32LE(value,1);
      scan();
      if (pair) {
        if (token!==44) throw 2;
        scan();
        bytes[5]=80;
        digits();
        if (literal==='pair-short') throw 2;
        bytes[6]=184;
        bytes.writeInt32LE(value,7);
        scan();
      }
      if (arith) {
        if (literal==='arith-short' || token!==41) throw 2;
        scan();
        if (token!==-1) throw 2;
        const opcode={1412:'01d0',20386:'29d0',14252:'0fafc2'}[op];
        return {status:0,bytes:Buffer.concat([bytes,Buffer.from('89c258'+opcode+'7109b90300000041ff5720','hex')])};
      }
      if (token!==-1) throw 2;
      return {status:0,bytes};
    }
    for (let i=0;i<3;i++) {
      scan();
      words.push(token,c,at+1,Math.min(data.length,at+1),fuel,value);
      if (i<2 && (token===0 || token===45)) digits();
    }
    const bytes=Buffer.alloc(72);
    words.forEach((v,i)=>bytes.writeInt32LE(v,4*i));
    return {status:0,bytes};
  } catch (status) {
    if (![2,3,6].includes(status)) throw status;
    return {status,bytes:Buffer.alloc(0)};
  }
}

function witness(image,expected,n) {
  const hosted=decodeSequence(expected);
  const counts={0:0,2:0,3:0,6:0};
  function check(data,error) {
    const result=oracle(data,error,n);
    try {
      assert.deepEqual(hosted(data,error),result);
      execute(image,expected,snapshot(data,error),[result.status,result.bytes],validateSnapshot,'sequence');
    } catch(e) { throw Error(JSON.stringify([n,data.toString('hex'),error]),{cause:e}); }
    counts[result.status]++;
  }
  const cases=['0','-1','9!a','1 2!','a0b','- 0!','2147483647','2147483648','-2147483648','-2147483649'];
  if (n===256) cases.push('',' ','!','!!','!!!','!0?','!\tInt\n?','a,b','a  b  c','0-1x',
    '-0-0+','-  12 -\t34a','-\r\n1!','23 42 1','12 -22 a','generate78A','A!generate','Int1!',
    '-','--','-a','-!','a-','! -\t','-generate','-Int','12 2147483648','0 -2147483649',
    '21474836470','-21474836480','000002147483647a','2147483647-2147483648!',
    '0000000000000000000000001Z','0123abc456','123abcdefg','a!abcdefg','12ß','1\0','!a\0');
  for (const text of cases) for (const fail of [false,true]) check(Buffer.from(text),fail);
  if (n>=255) for (const tail of ['','1','1!','1 2','-0','a','!']) for (const fail of [false,true])
    check(Buffer.from(tail.padStart(256,tail===''?'0':' ')),fail);
  assert.deepEqual([counts[0],counts[2],counts[3],counts[6]],[
    [0,0,0,20],[2,0,2,16],[4,0,4,12],[6,0,6,8],[6,0,6,8],[6,0,6,8],
    [8,4,8,0],[8,4,8,0],[8,4,8,0],[11,4,11,8],[39,30,43,0],
  ][budgets.indexOf(n)]);
  console.log('Native consecutive scans',n,counts);
}

function prepare(src,compilerBytes,slice) {
  assert.equal(digest(src),'17f5cf7425a112e4391dccf6927462a849cc42d6a42815cb01d408a691f3c26a');
  assert.equal(digest(slice),'f38b7c4f9c72d92f8b5dcf16533909eced6381391dfbda18fa78d70a9ee100c0');
  assert.equal(digest(compilerBytes),'718027c77e482e47bac1174423b46d4220e126ee210705e6cf575cbde853f895');
  const lines=src.toString().split('\n');
  // Pinned scan/suffix and digits. Use expr's numeric discriminator,
  // stopping before number's code emission. Retain its following scan.
  const driver=n=>['system limit '+n,...lines.slice(1,55),...lines.slice(87,103),
    'art next()->Int {',lines[274].replace('number()','digits()')+'}', 'return scan() }',
    'art main()->Int { bump() scan() next() next() return tok() }'].join('\n');
  const source=Buffer.from(require('./dispatch-check').compiler(slice,lines,'sequence'));
  assert.equal(digest(source),'f17f74a67cb979b2420769a4c174b320e4c2251005389af9c9b7037beae5d65f');
  const hosted=decode(compilerBytes,true);
  const {status,bytes}=hosted(source);
  assert.equal(status,0);
  assert.equal(digest(bytes),'9b9d32f430c4f7f923725ecf7e02021023cf50410a11d6826910364c3121636b');
  stack.checkAssembly(source,bytes,'tokcell');
  const restricted=decode(bytes,true);
  const rows=budgets.map(n=>{
    const input=Buffer.from(driver(n));
    assert.equal(input.length,1948+String(n).length);
    const ref=hosted(input);
    assert.equal(ref.status,0);
    assert.equal(ref.bytes.length,3262);
    assert.deepEqual(restricted(input),ref);
    stack.checkAssembly(input,ref.bytes,'sequence');
    return {input,n,ref};
  });
  const base=driver(256),small=base.replace(/\s+/g,' ');
  const bad=[base+' ',driver(257),small.replace('limit 256',''),small.replace('limit 256','limit -1'),
    ...['3','5','7','8','10','-1','ch()'].map(key=>small.replace('get(9)','get('+key+')')),
    small.replace('put(6,0)','put(8,0)'),small.replace('put(9,','put(10,'),
    small.replace('next() next()', 'next()'),small.replace('next() next()', 'next() next() next()'),
    small.replace('return tok()', 'return tok(1)'),small.replace('return tok()', 'return 0'),
    small+' art f()->Int{return 0}',small.slice(0,-1)].map(text=>{
      assert.notEqual(text,small);
      const input=Buffer.from(text);
      const ref=restricted(input);
      assert.deepEqual(ref,{status:2,bytes:Buffer.alloc(0)},text);
      return {input,ref};
    });
  const validate=(image,expected)=>assert.deepEqual(image,expected);
  for (let i=0;i<3262;i++) {
    const image=Buffer.from(rows[0].ref.bytes);
    image[i]^=1;
    assert.throws(()=>validate(image,rows[0].ref.bytes),assert.AssertionError);
  }
  function verify(dir) {
    for (const stage of ['stage2','stage3'])
      assert.deepEqual(fs.readFileSync(join(dir,'sequence.'+stage)),bytes);
    stack.linked(dir,bytes,'sequence');
    const images=[];
    for (const {input,n,ref} of [...bad,...rows]) {
      const r=spawnSync('./sequence',[],{cwd:dir,input,timeout:3000,maxBuffer:4096,
        env:{PATH:'/usr/bin:/bin',LC_ALL:'C'}});
      if (r.error) throw r.error;
      assert.deepEqual([r.status,r.stderr.length],[ref.status,0]);
      validate(r.stdout,ref.bytes);
      if (ref.status) continue;
      witness(r.stdout,ref.bytes,n);
      images.push(r.stdout);
    }
    console.log('Native sequence',images.length,'images,',bad.length,'empty rejections');
    return images;
  }
  return {source,verify};
}
module.exports={prepare,oracle};
