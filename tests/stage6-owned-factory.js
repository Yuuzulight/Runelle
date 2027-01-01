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
function check(src,expected,flags=[]) {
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
  execFileSync('cc',['-no-pie',f+'.o',runtime,'-Wl,-z,noexecstack','-o',f],opts);
  const r = spawnSync(f,[],opts);
  assert.equal(r.status,expected===3 ? 3 : 0,src+'\n'+r.stderr);
  assert.equal(r.stdout,expected===3 ? '' : expected,src);
  if (expected===3) trapped++; else passed++;
  return fs.readFileSync(f+'.o');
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
  console.log({passed,refused,trapped});
} finally {
  fs.rmSync(dir,{recursive:true,force:true});
}
