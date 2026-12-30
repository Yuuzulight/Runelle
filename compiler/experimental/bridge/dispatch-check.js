'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {createHash}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {decode}=require('./hosted');
const stack=require('./stack-check');
const {snapshot,validateSnapshot,model}=require('./walk-check').helpers;
const execute=require('./snapshot-witness');
const digest=b=>createHash('sha256').update(b).digest('hex');
const budgets=[0,1,255,256];

function driver(lines,n) {
  // Stop each branch at the first store. Preserve the pinned guard
  // order and all the comparisons, including both punctuation guards.
  return ['system limit '+n,lines[1],lines[2],...lines.slice(4,10),lines[12],lines[3],
    lines[10],lines[11],'art main()->Int { bump()',...lines.slice(29,32),
    ...lines.slice(33,37),...lines.slice(43,48),...lines.slice(49,53),'return tok() }'].join('\n');
}
function compiler(slice,lines,scan=false) {
  // Same expression and body parser as the token-cell profile. Use the
  // pinned sub arm and the bootstrap's existing final output loop.
  const tail=lines.slice(lines.lastIndexOf('  put(16,0)')).join('\n');
  const returns=scan==='result',init=returns || scan==='init',outer=init || scan==='outer';
  const dual=outer || scan==='dual';
  const arms=dual || scan==='arms';
  const choice=arms || scan==='choice';
  const typed=choice || scan==='typed';
  const nested=typed || scan==='nested';
  const arith=nested || scan==='arith';
  const pair=arith || scan==='pair';
  const literal=pair || scan==='litnum';
  const sequence=literal || scan==='sequence';
  const [input,cap,arts]=returns ? [7404,14353,38] : init ? [7394,14331,38] : outer ? [7423,14411,38] : dual ? [7171,13940,36] : arms ? [6814,13335,34] : choice ? [5425,10483,30] : typed ? [4569,8587,27] : nested ? [4063,7363,27] : arith ? [4029,7289,27] : pair ? [2758,4607,20] : literal ? [2350,3967,16] : sequence ? [1951,3262,12] : scan ? [1448,2318,10] : [839,1310,8];
  const body=slice.toString()
    .replace('lt(65537,get(2))','lt('+(input+1)+',get(2))')
    .replace('art emit()->Int {','art emit()->Int { if lt(pc(),'+cap+') {} else { bad() }')
    .replace('art word()->Int {','art word()->Int { if lt(get(5),0) { bad() } else {} if lt('+(cap-4)+',get(5)) { bad() } else {}')
    .replace('art pop()->Int {','art pop()->Int { if sp() {} else { bad() }')
    .replace(lines[152],lines[152]+'\n'+lines[153])
    .replace('add(eq(top(),1412),eq(top(),433))','add(add(eq(top(),1412),eq(top(),20386)),eq(top(),433))')
    .replace('lt(get(11),6)','lt(get(11),'+arts+')')
    .replace('if get(11) {} else','if eq(get(11),'+arts+') {} else')
    .replace('if get(18) {','if get(18) {} else { bad() } if get(18) {')
    .replace('digits()\n    if space()', 'digits() if lt(256,get(6)) { bad() } else {}\n    if space()')
    .replace(/ return 0\n\}$/, ' if sp() { bad() } else {} if eq(pc(),'+cap+') {} else { bad() }\n'+tail);
  if (!scan) return body;
  // Only the pinned sign and accumulator cells are additional literals.
  const extended=sequence ? body.replace('add(lt(get(6),2),eq(get(6),2))',
    'add(add(lt(get(6),2),eq(get(6),2)),add(eq(get(6),6),eq(get(6),9)))') : body;
  const numeric=extended.replace(lines[153],lines[153]+'\n'+lines[154])
    .replace('add(eq(top(),1412),eq(top(),20386))',
      'add(eq(top(),1412),add(eq(top(),20386),eq(top(),14252)))');
  if (!literal) return numeric;
  // Only the five output destinations in emit() and word(), in order.
  // Cell 90 tracks their base literals. The offset is the nullary pc()
  // for the opcode and exactly get(5) for each of the four word bytes.
  const destination=[
    'if eq(tok(),1412) {',
    '  put(8,1412) push() scan()',
    '  if eq(tok(),40) { scan() } else { bad() }',
    '  if eq(tok(),0) {} else { bad() } number()',
    '  if eq(get(90),4095) { if eq(get(6),4096) {} else { bad() } } else { if eq(get(6),get(90)) {} else { bad() } }',
    '  if lt(4099,get(90)) { bad() } else {}',
    '  if eq(tok(),44) { scan() } else { bad() } put(4,80) emit()',
    '  if eq(get(90),4095) {',
    '    if eq(tok(),771) {} else { bad() } expr()',
    '  } else {',
    '    if eq(tok(),7604) {} else { bad() } expr()',
    '    if eq(get(6),5) {} else { bad() }',
    '  }',
    '  if eq(tok(),41) { scan() } else { bad() }',
    '  numarg() binary() pop() put(90,add(get(90),1))',
    '} else { cell() }',
  ].join('\n');
  const emitter=numeric.replace('art main()->Int {\n  header()', 'art main()->Int {\n  put(90,4095) header()')
    .replace('if sp() { bad()', 'if eq(get(90),4100) {} else { bad() } if sp() { bad()')
    .replace('add(lt(get(6),2),eq(get(6),2))','lt(get(6),6)')
    .replace(lines[155],lines[155]+'\n'+lines[156])
    .replace('add(eq(top(),67268),eq(top(),17332))',
      'add(add(eq(top(),67268),eq(top(),19986)),eq(top(),17332))')
    .replace('if eq(top(),17332) { cell() }','if eq(top(),17332) { '+destination+' }');
  // The numeric arm resets the type tag. numarg also contains the
  // unreachable Bool bookkeeping store, denied by the runtime.
  const operands=pair ? emitter.replace('add(lt(get(6),6),add(eq(get(6),6),eq(get(6),9)))',
    'add(add(lt(get(6),6),add(eq(get(6),6),eq(get(6),9))),add(eq(get(6),60),eq(get(6),71)))') : emitter;
  if (!arith) return operands;
  // Lower exactly the stack addresses in push and top after word's
  // five stores. The only permitted variable part is a call to sp().
  const slot=(base,phase)=>[
    'if eq(get(90),'+phase+') {',
    ' if eq(tok(),1412) {} else { bad() } put(8,1412) push() scan()',
    ' if eq(tok(),40) { scan() } else { bad() }',
    ' if eq(tok(),0) {} else { bad() } number()',
    ' if eq(get(6),'+base+') {} else { bad() }',
    ' if eq(tok(),44) { scan() } else { bad() } put(4,80) emit()',
    ' if eq(tok(),880) {} else { bad() } expr() numarg()',
    ' if eq(tok(),41) { scan() } else { bad() }',
    ' binary() pop() put(90,add(get(90),1))',
    '}',
  ].join('\n');
  const index=outer ? 'add(eq(get(6),42),eq(get(6),43))' : 'eq(get(6),42)';
  const names=dual ? 'add(eq(get(6),3700),eq(get(6),3701))' : 'eq(get(6),3700)';
  return operands.replace('if eq(get(90),4100) {}','if eq(get(90),4102) {}')
    .replace('add(lt(get(6),6),add(eq(get(6),6),eq(get(6),9)))',arms ?
      'add(add(lt(get(6),10),add(eq(get(6),14),eq(get(6),15))),add(add(eq(get(6),40),eq(get(6),41)),add('+index+','+names+')))' :
      choice ? 'add(lt(get(6),10),add(eq(get(6),14),eq(get(6),15)))' : 'lt(get(6),10)')
    .replace(destination,slot(100,4100).replace('if eq(get(90),4100)', 'if band(eq(tok(),1412),eq(get(90),4100))')+' else { '+destination+' }')
    .replace('cell() numarg() put(4,137)',
      'if eq(tok(),1412) { '+slot(99,4101)+' else { bad() } } else { cell() } numarg() put(4,137)');
}
function prepare(src,compilerBytes,slice) {
  assert.equal(digest(src),'17f5cf7425a112e4391dccf6927462a849cc42d6a42815cb01d408a691f3c26a');
  assert.equal(digest(slice),'f38b7c4f9c72d92f8b5dcf16533909eced6381391dfbda18fa78d70a9ee100c0');
  assert.equal(digest(compilerBytes),'718027c77e482e47bac1174423b46d4220e126ee210705e6cf575cbde853f895');
  const lines=src.toString().split('\n');
  const source=Buffer.from(compiler(slice,lines));
  assert.equal(digest(source),'30878759c07a072d8d7b99bb5037e822f2a12d1b660d4bbf763d24f60daaad1c');
  const hosted=decode(compilerBytes,true);
  const {status,bytes}=hosted(source);
  assert.equal(status,0);
  assert.equal(digest(bytes),'cb4daef11433ffda2f57cf0d4ed7f1daa8eb9027c9c006229c1d9364f5bf0ad3');
  stack.checkAssembly(source,bytes,'tokcell');
  const restricted=decode(bytes,true);
  const rows=budgets.map(n=>{
    const input=Buffer.from(driver(lines,n));
    assert.equal(input.length,n<10 ? 837 : 839);
    const ref=hosted(input);
    assert.equal(ref.status,0);
    assert.equal(ref.bytes.length,1310);
    assert.deepEqual(restricted(input),ref);
    stack.checkAssembly(input,ref.bytes,'initial');
    return {input,n,ref};
  });
  const base=driver(lines,256),small=base.replace(/\s+/g,' ');
  const bad=[base+' ',driver(lines,257),small.replace('limit 256',''),small.replace('limit 256','limit -1'),
    small.replace('get(1)','get(3)'),small.replace('put(1,0)','put(ch(),0)'),
    small.replace('digit()', 'alpha()'),small.replace('if alpha()', 'if unknown()'),
    small.replace('return tok()', 'return tok(1)'),small.replace('return tok()', 'return 0'),
    small.replace('return tok()', 'ch() return tok()'),small+' art f()->Int{return 0}',
    small.replace(lines[3],''),small.slice(0,-1)].map(text=>{
      assert.notEqual(text,small);
      const input=Buffer.from(text);
      const ref=restricted(input);
      assert.deepEqual(ref,{status:2,bytes:Buffer.alloc(0)},text);
      return {input,ref};
    });
  // Never submit a mutation to the linker or to the driver.
  const validate=(image,expected)=>assert.deepEqual(image,expected);
  for (let i=0;i<1310;i++) {
    const image=Buffer.from(rows[0].ref.bytes);
    image[i]^=1;
    assert.throws(()=>validate(image,rows[0].ref.bytes),assert.AssertionError);
  }
  function verify(dir) {
    for (const stage of ['stage2','stage3'])
      assert.deepEqual(fs.readFileSync(join(dir,'dispatch.'+stage)),bytes);
    stack.linked(dir,bytes,'dispatch');
    const images=[];
    for (const {input,n,ref} of [...bad,...rows]) {
      const result=spawnSync('./dispatch',[],{cwd:dir,input,timeout:3000,maxBuffer:2048,
        env:{PATH:'/usr/bin:/bin',LC_ALL:'C'}});
      if (result.error) throw result.error;
      assert.deepEqual([result.status,result.stderr.length],[ref.status,0]);
      validate(result.stdout,ref.bytes);
      if (ref.status) continue;
      witness(result.stdout,ref.bytes,n);
      images.push(result.stdout);
    }
    console.log('Native dispatch',images.length,'images,',bad.length,'empty rejections');
    return images;
  }
  return {source,verify};
}

function witness(image,expected,n) {
  const counts={0:0,2:0,3:0,6:0};
  function check(data,error) {
    const [initial,state]=model(n,data,error);
    let status=initial,token;
    if (!status) {
      const c=state.readInt32LE(),s=String.fromCharCode(c);
      if (/[a-z0-9]/.test(s)) token=0;
      else if (/[A-Z]/.test(s)) token=s.charCodeAt(0)-64;
      else if (c===-1) token=-1;
      else if (c>=33 && c<=126) token=c;
      else status=2;
    }
    const out=Buffer.alloc(status ? 0 : 24);
    if (!status) {
      state.copy(out);
      out.writeInt32LE(token,16);
      out.writeInt32LE(token,20);
    }
    execute(image,expected,snapshot(data,error),[status,out],validateSnapshot,'dispatch');
    counts[status]++;
  }
  for (const data of [Buffer.alloc(0),Buffer.of(9),Buffer.from(' 0'),Buffer.from(' a'),
    Buffer.from(' Z'),Buffer.from(' !'),Buffer.of(13,255),Buffer.alloc(255,10),
    Buffer.alloc(256,32),Buffer.concat([Buffer.alloc(255,9),Buffer.of(65)])])
    for (const error of [false,true]) check(data,error);
  if (n===256) for (let c=0;c<256;c++) check(Buffer.of(c),false);
  assert.deepEqual([counts[0],counts[2],counts[3],counts[6]],{
    0:[1,0,1,18],1:[10,2,2,6],255:[13,2,3,2],256:[112,160,4,0],
  }[n]);
  console.log('Native dispatch budget',n,counts);
}
module.exports={prepare,compiler};
