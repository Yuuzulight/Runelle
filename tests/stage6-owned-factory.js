'use strict';
// Linux x64. node tests/stage6-owned-factory.js <rc6> <runtime.o>
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync,execFileSync} = require('node:child_process');
const [compiler,runtime] = process.argv.slice(2);
assert(compiler && runtime);
const dir = fs.mkdtempSync(path.join(os.tmpdir(),'rc6-factory-'));
const opts = {encoding:'utf8',timeout:10000};
let passed=0, refused=0, trapped=0;
function check(src,expected,flags=[],objects=[]) {
  const f = path.join(dir,'fixture'+(passed+refused+trapped));
  fs.writeFileSync(f+'.runelle',src);
  const c = spawnSync(compiler,[f+'.runelle',...flags,'-o',f+'.o'],opts);
  assert.equal(c.status,expected===undefined ? 2 : 0,src+'\n'+c.stderr);
  if (expected===undefined) {
    assert(!fs.existsSync(f+'.o'));
    refused++;
    return;
  }
  assert.doesNotMatch(execFileSync('objdump',['-d',f+'.o'],opts),/\b(call|jmp)q?\s+\*/);
  execFileSync('cc',['-no-pie',f+'.o',...objects,runtime,'-Wl,-z,noexecstack','-o',f],opts);
  const r = spawnSync(f,[],opts);
  assert.equal(r.status,typeof expected==='number' ? expected : 0,src+'\n'+r.stderr);
  assert.equal(r.stdout,typeof expected==='number' ? '' : expected,src);
  if (typeof expected==='number') trapped++; else passed++;
  return fs.readFileSync(f+'.o');
}
// Cover scalar snapshots with and without one final Handle. Build small modules to stay
// below the compiler's per-module limits on types and literal bodies.
function layouts(header, main) {
  const types = {i:'i64',u:'u64',b:'bool',h:'Handle'};
  const rows = [];
  function visit(shape) {
    if (shape) rows.push(shape);
    if (shape.length < 5 && !shape.endsWith('h'))
      for (const k of Object.keys(types)) visit(shape+k);
  }
  visit('');
  assert.equal(rows.length,484);
  for (let start=0; start<rows.length; start+=20) {
    let decl='',body='';
    for (const shape of rows.slice(start,start+20)) {
      const params=[],args=[],terms=[];
      let expected=0;
      for (const [j,k] of [...shape].entries()) {
        const a='a'+j;
        params.push(a+':'+types[k]);
        args.push({i:-(10+j)+'i64',u:(13+j)+'u64',b:j%2?'false':'true',h:'move(raw)'}[k]);
        const term={i:a,u:'i64('+a+')',b:'(if '+a+' {23} else {33})',h:a+'[x]'}[k];
        terms.unshift(term+'*'+(j+1));
        expected+={i:-10-j,u:13+j,b:j%2?33:23,h:65}[k]*(j+1);
      }
      const name='make'+shape;
      decl+='fn '+name+'('+params+')->owned Fn(i64)->i64{return |x:i64|->i64{x+'+terms.join('+')+'}}\n';
      const moved=shape.endsWith('h');
      const second=expected+1+(moved?shape.length:0);
      const test='using f='+name+'('+args+'){geis f(0)=='+expected+' && f(1)=='+second+'}';
      body+=(moved?'using raw="AB"{'+test+' geis r6_vheap_live_handles()==0u64}':test)+'\n';
    }
    for (const flags of [[],['-O0']]) check(header+decl+main(body),'',flags);
  }
}
const pre = `program
extern fn r6_print_i64(n:i64)->i64
extern fn r6_vheap_live_handles()->u64
fn trace(n:i64)->i64 {r6_print_i64(n) return n}
`;
const factory = 'fn make(a:i64,b:i64)->owned Fn(i64)->i64 {return |x:i64|->i64 {b+x*a}} ';
const main = body=>'fn main()->i64{'+body+' geis r6_vheap_live_handles()==0u64 return 0}';
const bind = body=>'using f=make(2,3){'+body+'}';
const run = body=>pre+factory+main(body);
try {
  const example = fs.readFileSync(path.join(__dirname,'../examples/stage6/ergonomics/owned_factory.runelle'),'utf8');
  const standard = example.replace(/\b(spell|art|form|bind|ward)\b/g,
    x=>({spell:'program',art:'fn',form:'struct',bind:'let',ward:'geis'})[x]);
  assert.deepEqual(check(example,'weighted=523\n'),check(standard,'weighted=523\n'));
  const stress = run(`
    let mut n=3
    using f=make(trace(n),trace(2)){
      n=9
      using g=make(trace(f(1)),trace(-4)){
        for i in 0..1024 {
          using h=make(i,1){
            geis h(2)==i*2+1 && f(g(2))==20 && g(f(2))==36
            geis r6_vheap_live_handles()==0u64
            if i==0 {continue}
            if i==1023 {break}
          }
        }
      }
      r6_print_i64(f(trace(4)))
    }
  `);
  for (const flags of [[],['-O0'],['-g'],['-O0','-g']]) {
    const obj = check(stress,'3\n2\n5\n-4\n4\n14\n',flags);
    // Never generate an environment allocator, drop, or indexed load.
    assert.doesNotMatch(obj.toString('latin1'),/r6_(?:alloc|free|get64|set64)\x00/);
  }
  check(run('using f=make(1,0){geis f(0x8000000000000000)==0x8000000000000000}'),'');
  check(run('using f=make(2,0){r6_print_i64(f(9223372036854775807))}'),3);
  check(pre+factory.replace('b+x*a','x')+main(bind('geis f(9)==9')),'');
  // Each earlier ? bypasses exactly the unentered regions.
  const errors = pre+factory+`
    extern fn r6_free(h:Handle)->i64
    struct Pair{left:Handle,right:Handle}
    enum R{Ok(i64),Err(i64)}
    fn step(stop:i64,n:i64)->R {trace(n) if n==stop{return R::Err(n)} return R::Ok(n)}
    fn test(stop:i64)->R {
      using p=Pair{left:"x",right:"y"} {
        using m=move(p) {
          using view=borrow(m) {
            using f=make(step(stop,1)?,step(stop,2)?) {
              defer trace(9)
              let answer=f(step(stop,3)?)
              return R::Ok(answer+view.left[0])
            }
          }
        }
      }
      return R::Err(99)
    }
    fn result(i:i64)->i64{return match test(i){R::Ok(n)=>n,R::Err(e)=>-e}}
  `;
  for (const [k,v,log] of [[1,-1,'1'],[2,-2,'12'],[3,-3,'1239'],[0,125,'1239']])
    check(errors+main('geis result('+k+')=='+v),Array.from(log,n=>n+'\n').join(''));

  for (const expr of ['let g=f','let z=f.__env','let z=f.__fp','let z=u64(f)','let z=f[0]',
    'return f','f=3','let g=||->i64{f(1)}','let z=f()','let z=f(1,2)','let z=f(true)',
    'let z=f(1u64)','using g=move(f){}','using g=borrow(f){}','defer f(1)','let z=f"{f}"',
    'let z=__clos_0(1,2,3)']) check(run(bind(expr)));
  for (const expr of ['let z=make','let z=make(1,2)','return make(1,2)','defer make(1,2)',
    'let make=2 using f=make(1,2){}','using f=make(1,true){}','using f=make(1){}',
    'using f=make(1,2,3){}','using f=make(1,2).__env{}',bind('')+' let z=f(1)']) check(run(expr));
  for (const [from,to] of [
    ['fn make','export fn make'],['a:i64','a:Handle'],['b:i64','a:i64'],['b:i64','b:bool'],
    ['owned Fn','owned fn'],['Fn(i64)','Fn(bool)'],['Fn(i64)->i64','Fn(i64)->u64'],
    ['return |','let k=2 return |'],['x:i64','x:u64'],['x:i64','a:i64'],['x:i64','x:i64,y:i64'],
    ['|->i64','|->u64'],['b+x*a','true'],['b+x*a','a=0 b+x*a'],['b+x*a','return true b+x*a'],
    ['b+x*a}}','b+x*a} return 1}']
  ]) check(pre+factory.replace(from,to)+main(bind('')));
  check(pre+main(bind(''))+factory);
  check(pre+factory.replace('owned ','')+main(bind('')));
  for (const target of ['ptx','spirv','wasm32']) check(run(bind('')),undefined,['--target',target]);
  const env = fs.readFileSync(path.join(__dirname,'../examples/stage6/ergonomics/owned_environment.runelle'),'utf8');
  assert.deepEqual(check(env,'264\n'),check(env.replace(/\b(spell|art|bind|ward)\b/g,
    x=>({spell:'program',art:'fn',bind:'let',ward:'geis'})[x]),'264\n'));
  const header = pre + `
    extern fn r6_free(h:Handle)->i64
    extern fn r6_len(h:Handle)->u64
    fn live()->i64{return trace(i64(r6_vheap_live_handles()))}
  `;
  layouts(header,main);
  const read = 'fn read(buf:Handle)->owned Fn(i64)->i64{return |i:i64|->i64{buf[i]}} ';
  const use = body=>'using raw="AZ" {using f=read(move(raw)) {'+body+'}}';
  const owned = body=>header+read+main(body);
  for (const flags of [[],['-O0'],['-g'],['-O0','-g']]) {
    check(owned('for i in 0..1024 {'+use(`
      geis f(0)==65 && f(1)==90 && r6_vheap_live_handles()==1u64
      if i==0 {continue}
      if i==1023 {break}
    `)+ ' geis r6_vheap_live_handles()==0u64 }'),'',flags);
    check(env,'264\n',flags);
  }
  check(owned(use('defer live() using other="Z" {using g=read(move(other)){geis g(0)==f(1) defer live()}}')),'2\n1\n');
  check(owned(use('geis f(0)==65')).replace('buf[i]','using v=borrow(buf){geis v.len()==2u64} buf[i]'),'');
  check(owned('using raw="AB"{using f=read(move(raw)){} live()}'),'0\n');
  for (const i of [-1,2]) check(owned(use('trace(f('+i+'))')),2);
  check(env.replace('calibrate(2,','calibrate(9223372036854775807,'),3);
  for (const [args,values,body] of [
    ['a:i64','7','a+i'],['a:bool,b:u64','true,7u64','if a {i64(b)+i} else {0}'],
    ['a:u64,b:i64,c:bool','3u64,4,true','if c {i64(a)+b+i} else {0}'],
    ['a:i64,b:i64,c:i64,d:i64','1,2,3,1','a+b+c+d+i']
  ]) check(pre+'fn sum('+args+')->owned Fn(i64)->i64{return |i:i64|->i64{'+body+'}} '+
    main('using f=sum('+values+'){geis f(3)==10}'),'');
  const fallible = header+`
    enum R{Ok(i64),Err(i64)}
    fn step(stop:i64,n:i64)->R {trace(n) if n==stop{return R::Err(n)} return R::Ok(n)}
    fn sample(a:i64,b:i64,data:Handle)->owned Fn(i64)->i64{return |i:i64|->i64{a+b+data[i]}}
    fn test(stop:i64)->R {
      defer live()
      using raw="A" {
        using f=sample(step(stop,1)?,step(stop,2)?,move(raw)) {
          defer live()
          return R::Ok(f(step(stop,3)?-3))
        }
      }
      return R::Err(9)
    }
    fn result(i:i64)->i64{return match test(i){R::Ok(n)=>n,R::Err(e)=>-e}}
  `;
  for (const [stop,v,log] of [[1,-1,'10'],[2,-2,'120'],[3,-3,'12310'],[0,68,'12310']])
    check(fallible+main('geis result('+stop+')=='+v),Array.from(log,n=>n+'\n').join(''));

  for (const expr of ['raw','borrow(raw)','move(missing)','move(raw[0])','"x"','move(1)','move(raw),0'])
    check(owned(use('')).replace('move(raw)',expr));
  for (const op of ['raw[0]=88','let n=raw[0]','using v=borrow(raw){}','using g=read(move(raw)){}'])
    for (const body of [use(op),'using raw="AZ"{using f=read(move(raw)){} '+op+'}']) check(owned(body));
  for (const op of ['buf[i]=0','let x=buf','let g=||->i64{buf[0]}','defer r6_free(buf)',
    'r6_free(buf)','using x=move(buf){}','let n=u64(buf)','return buf'])
    check(owned(use('')).replace('buf[i]',op+' buf[i]'));
  for (const scope of ['using v=borrow(raw){@}','if true {@}','for i in 0..2 {@}','defer live() @'])
    check(owned('using raw="X"{'+scope.replace('@','using f=read(move(raw)){}')+'}'));
  check(owned('let raw=1 using f=read(move(raw)){}'));
  check(header+'struct P{h:Handle} '+read+main('using p=P{h:"X"}{using f=read(move(p)){}}'));
  for (const args of ['','a:f64','a:Handle,b:Handle','a:Handle,b:bool','a:i64,b:i64,c:i64,d:i64,e:i64,f:i64'])
    check(header+'fn bad('+args+')->owned Fn(i64)->i64{return |i:i64|->i64{i}} '+main(''));
  const channels = fs.readFileSync(path.join(__dirname,'../examples/stage6/ergonomics/owned_channels.runelle'),'utf8');
  assert.deepEqual(check(channels,'397\n'),check(channels.replace(/\b(spell|art|form|ward)\b/g,
    x=>({spell:'program',art:'fn',form:'struct',ward:'geis'})[x]),'397\n'));
  const pair = 'struct Pair{left:Handle,right:Handle} ';
  const reader = 'fn make(p:Pair)->owned Fn(i64)->i64{return |i:i64|->i64{p.left[i]+p.right[i]}} ';
  const input = body=>'using raw=Pair{right:"CD",left:"AB"}{'+body+'}';
  const capture = body=>'using f=make(move(raw)){'+body+'}';
  const runPair = body=>header+pair+reader+main(input(body));
  check(runPair(capture('geis f(1)==134 defer live()')+' live()'),'2\n0\n');
  check(runPair(capture('')+' live()').replace('p.left[i]+p.right[i]','i'),'0\n');
  check(runPair(capture('geis f(0)==132')).replace('p.left[i]+p.right[i]',
    'using v=borrow(p){return v.left[i]+v.right[i]} 0'),'');
  check(runPair(capture('trace(f(2))')),2);
  check(runPair(capture('geis f(0)==65')).replace('right:Handle','').replace('right:"CD",','')
    .replace('+p.right[i]',''),'');
  const stressPair = header+pair+`
    fn read(a:bool,b:u64,c:i64,p:Pair)->owned Fn(i64)->i64 {
      return |i:i64|->i64 {if a {p.right[i]+i64(b)+c*p.left[i]} else {0}}
    }
  `+main('for k in 0..512 {'+input(`
    using q=move(raw){
      using f=read(true,5u64,2,move(q)){
        geis f(0)==202 && f(1)==205 && r6_vheap_live_handles()==2u64
        if k==0 {continue}
        if k==511 {break}
      }
      geis r6_vheap_live_handles()==0u64
    }
  `)+'}');
  for (const flags of [[],['-O0'],['-g'],['-O0','-g']]) check(stressPair,'',flags);
  const pairErrors = fallible.replace('enum R',pair+'enum R').replace('data:Handle','data:Pair')
    .replace('data[i]','data.left[i]+data.right[i]').replace('raw="A"','raw=Pair{left:"A",right:"B"}');
  for (const [stop,v,log] of [[1,-1,'10'],[2,-2,'120'],[3,-3,'12320'],[0,134,'12320']])
    check(pairErrors+main('geis result('+stop+')=='+v),Array.from(log,n=>n+'\n').join(''));
  for (const op of ['p.left[0]=3','r6_free(p.right)','let leak=p','return i64(p.left)',
    'using v=borrow(p){v.right[0]=3}','using x=move(p){}','let g=||->i64{p.right[0]}',
    'defer r6_free(p.left)','using g=make(move(p)){}','let x=p.other[0]'])
    check(runPair(capture('')).replace('p.left[i]+p.right[i]',op+' p.left[i]'));
  for (const op of ['raw.left[0]=1','let n=raw.right.len()','using v=borrow(raw){}',capture('')])
    for (const body of [capture(op),capture('')+op]) check(runPair(body));
  for (const expr of ['raw','borrow(raw)','move(raw.left)','move(raw),move(raw)'])
    check(runPair(capture('')).replace('move(raw)',expr));
  for (const op of ['defer live() @','if true {@}','using v=borrow(raw){@}'])
    check(runPair(op.replace('@',capture(''))));
  check(header+pair+pair.replace('Pair','Other')+reader+main(input(capture('')).replace('Pair','Other')));
  check(header+pair+reader+main('using raw="A"{'+capture('')+'}'));
  for (const bad of ['Pair','Pair,a:i64','Pair,q:Pair','Pair,h:Handle'])
    check(header+pair+reader.replace('p:Pair','p:'+bad).replace('p.left[i]+p.right[i]',
      bad==='Pair'?'p':'i')+main(''));
  check(stressPair.replace('a:bool','extra:i64,a:bool').replace('read(true','read(1,true'));
  for (const decl of ['export '+pair,'struct Pair{x:i64,y:Handle}','struct Pair{x:Handle,y:Handle,z:Handle}',
    'struct Inner{h:Handle} struct Pair{x:Inner}'])
    check(header+decl+reader.replace('p.left[i]+p.right[i]','i')+main(''));
  // Imported records carry a public field layout without private ownership metadata.
  const dep=path.join(dir,'foreign');
  fs.writeFileSync(dep+'.runelle','module foreign\nexport '+pair+'\nexport fn inc(n:i64)->i64{return n+1}');
  execFileSync(compiler,[dep+'.runelle','--lib','--emit-rmi',dep+'.rmi','-o',dep+'.o'],opts);
  const imports=['--import-rmi',dep+'.rmi'];
  check(header+main(''),'',imports);
  check(header+reader+main(''),undefined,imports);
  // Import the nominal declaration. Only the client acquires or drops buffers.
  const modules=path.join(__dirname,'../examples/stage6/ergonomics/modules');
  const provider=path.join(modules,'meter.runelle');
  const app=fs.readFileSync(path.join(modules,'readings.runelle'),'utf8');
  const meter=path.join(dir,'meter');
  execFileSync(compiler,[provider,'--lib','--emit-rmi',meter+'.rmi','-o',meter+'.o'],opts);
  const flags=['--import-rmi',meter+'.rmi'];
  for (const mode of [[],['-O0'],['-g'],['-g','-O0']])
    check(app,'397\n',[...flags,...mode],[meter+'.o']);
  const imported=src=>src.replace('program','program import foreign').replace(pair,'');
  check(imported(stressPair),'',imports);
  for (const [stop,v,log] of [[1,-1,'10'],[2,-2,'120'],[3,-3,'12320'],[0,134,'12320']])
    check(imported(pairErrors)+main('geis result('+stop+')=='+v),
      Array.from(log,n=>n+'\n').join(''),imports);
  check(imported(runPair(capture('trace(f(2))'))),2,imports);
  const both=[...flags,...imports];
  check(app.replace('import meter','import meter import foreign'),'397\n',both,[meter+'.o']);
  for (const [from,to] of [
    ['import meter',''],['import meter','import foreign'],['reader(move(raw))','reader(raw)'],
    ['move(raw)','move(raw.left)'],['move(raw)','borrow(raw)'],['art reader','export art reader'],
    ['weighted(data.left[i], data.right[i])','data.left[i]=1 0'],
    ['weighted(data.left[i], data.right[i])','r6_free(data.right)'],
    ['ward r6_vheap_live_handles() == 0u64','raw.left[0]=0'],
    ['r6_print_i64(read(0) + read(1))','using again=borrow(raw){}'],
    ['using read = reader(move(raw))','defer r6_print_i64(0) using read = reader(move(raw))'],
    ['import meter','import meter form Stereo{left:Handle,right:Handle}']
  ]) {
    assert(app.includes(from));
    check(app.replace(from,to),undefined,both);
  }
  // Same fields under a different nominal ID, in both CLI import orders.
  const wrong=app.replace('import meter','import meter import foreign').replace('raw = Stereo','raw = Pair');
  check(wrong,undefined,both);
  check(wrong,undefined,[...imports,...flags]);
  const consumer=imported(runPair(capture('geis f(0)==132')));
  let serial=0;
  function other(source) {
    const file=path.join(dir,'dep'+serial++);
    fs.writeFileSync(file+'.runelle',source);
    execFileSync(compiler,[file+'.runelle','--lib','--emit-rmi',file+'.rmi','-o',file+'.o'],opts);
    return ['--import-rmi',file+'.rmi'];
  }
  const collision=other('module different export '+pair);
  const duplicate=other('module foreign export struct Extra{h:Handle}');
  for (const depFlags of [collision,duplicate]) {
    check(consumer,undefined,[...imports,...depFlags]);
    check(consumer,undefined,[...depFlags,...imports]);
  }
  check(consumer,undefined,other('module foreign export struct Pair{left:i64,right:Handle}'));
  check(consumer,undefined,other('module foreign export struct Pair{left:Handle,right:Handle,x:Handle}'));
  check(consumer.replace('right:"CD",','').replace('+p.right[i]','').replace('==132','==65'),'',
    other('module foreign export struct Pair{left:Handle}'));
  // Stale checksum and correctly rehashed but invalid declarations.
  const wire=fs.readFileSync(dep+'.rmi','utf8');
  function stamp(text) {
    const payload=text.slice(27,-4);
    let h=14695981039346656037n;
    for (const c of Buffer.from(payload)) h=BigInt.asUintN(64,(h^BigInt(c))*1099511628211n);
    return text.replace(/^HASH .+$/m,'HASH '+h.toString(16).padStart(16,'0'));
  }
  assert.equal(stamp(wire),wire);
  for (const bad of [wire.replace('inc','add'),wire.slice(0,-1),wire+'END\n',
    stamp(wire.replace('sysv-x64','other')),stamp(wire.replace('right:','left:')),
    stamp(wire.replace('Pair 2','Pair 02')),stamp(wire.replace('left:Handle','left:str')),
    stamp(wire.replace('MODULE foreign','MODULE foreign\nMODULE foreign'))]) {
    assert.notEqual(bad,wire);
    const file=path.join(dir,'bad.rmi');
    fs.writeFileSync(file,bad);
    check(imported(header+reader+main('')),undefined,['--import-rmi',file]);
  }
  // A second library imports the type and exports only a checked scalar call.
  const wrap=path.join(dir,'wrap');
  fs.writeFileSync(wrap+'.runelle','module wrap import foreign\nextern fn r6_free(h:Handle)->i64\n'+reader+
    'export fn getSum(i:i64)->i64{'+input(capture('return inc(f(i))'))+' return 0}');
  execFileSync(compiler,[wrap+'.runelle',...imports,'--lib','--emit-rmi',wrap+'.rmi','-o',wrap+'.o'],opts);
  const published=fs.readFileSync(wrap+'.rmi','utf8');
  assert.match(published,/^FN getSum 1 i64 -> i64$/m);
  assert.doesNotMatch(published,/Pair|Handle|make|__clos/);
  check(pre+main('geis getSum(0)==133 && getSum(1)==135'),'',
    ['--import-rmi',wrap+'.rmi'],[wrap+'.o',dep+'.o']);
  // A library may keep the entire owner private and export a scalar wrapper.
  const lib=path.join(dir,'channels');
  fs.writeFileSync(lib+'.runelle','module channels\nextern fn r6_free(h:Handle)->i64\n'+pair+reader+
    'export fn sum(i:i64)->i64{'+input(capture('return f(i)'))+' return 0}');
  execFileSync(compiler,[lib+'.runelle','--lib','--emit-rmi',lib+'.rmi','-o',lib+'.o'],opts);
  const api=fs.readFileSync(lib+'.rmi','utf8');
  assert.match(api,/^FN sum 1 i64 -> i64$/m);
  assert.doesNotMatch(api,/Pair|Handle|make|__clos/);
  assert.doesNotMatch(execFileSync('nm',['-g',lib+'.o'],opts),/make|__clos/);
  check(pre+main('geis sum(0)==132 && sum(1)==134'),'', ['--import-rmi',lib+'.rmi'],[lib+'.o']);
  console.log({passed,refused,trapped});
} finally {
  fs.rmSync(dir,{recursive:true,force:true});
}
