'use strict';
// Linux x64. node tests/stage6-owner-composition.js <compiler> <runtime.o>
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync,execFileSync} = require('node:child_process');
const [compiler,runtime] = process.argv.slice(2);
assert(compiler && runtime);
const dir = fs.mkdtempSync(path.join(os.tmpdir(),'rc6-compose-'));
const opts = {encoding:'utf8',timeout:10000};
const modules = path.join(__dirname,'../examples/stage6/ergonomics/modules');
const meter = path.join(dir,'meter');
const imports = ['--import-rmi',meter+'.rmi'];
const probe = path.join(dir,'probe.c');
let passed=0,refused=0,trapped=0;
function check(src,expected,flags=[],status=0) {
  const file = path.join(dir,'case'+(passed+refused+trapped));
  fs.writeFileSync(file+'.runelle',src);
  const c=spawnSync(compiler,[file+'.runelle',...flags,'-o',file+'.o'],opts);
  assert.equal(c.status,expected===undefined?2:0,src+'\n'+c.stderr);
  if (expected===undefined) {
    assert(!fs.existsSync(file+'.o'));
    refused++;
    return;
  }
  execFileSync('cc',['-no-pie',file+'.o',probe,meter+'.o',runtime,
    '-Wl,--wrap=r6_free,-z,noexecstack','-o',file],opts);
  const r=spawnSync(file,[],opts);
  assert.equal(r.status,status,src+'\n'+r.stderr);
  assert.equal(r.stdout,expected,src);
  if (status) trapped++; else passed++;
}
const pre=`program
extern fn r6_free(h:Handle)->i64
extern fn r6_alloc(n:u64)->Handle
extern fn r6_len(h:Handle)->u64
extern fn r6_vheap_live_handles()->u64
extern fn r6_print_u64(n:u64)->i64
fn live()->i64 {return r6_print_u64(r6_vheap_live_handles())}
struct Pair {left:Handle,right:Handle}
struct Other {left:Handle,right:Handle}
fn reader(input:Pair)->owned Fn(i64)->i64{return |i:i64|->i64{input.left[i]*2+input.right[i]}}
`;
const main=body=>pre+'fn main()->i64{'+body+' geis r6_vheap_live_handles()==0u64 return 0}';
const owners=body=>'using a="A"{using b="BC"{'+body+'}}';
const join=body=>'using p=Pair{left:move(a),right:move(b)}{'+body+'}';
const run=body=>main(owners(join(body)));
const release='1002\n1001\n';
try {
  // Observe the real releases without changing the runtime. Lengths distinguish
  // allocations even when their field and expression orders are reversed.
  fs.writeFileSync(probe,`#include <stdint.h>
extern int64_t __real_r6_free(uint64_t);
extern uint64_t r6_len(uint64_t);
extern int64_t r6_print_u64(uint64_t);
int64_t __wrap_r6_free(uint64_t h) {
  r6_print_u64(1000+r6_len(h));
  return __real_r6_free(h);
}
`);
  execFileSync(compiler,[path.join(modules,'meter.runelle'),'--lib','--emit-rmi',meter+'.rmi','-o',meter+'.o'],opts);
  const demo=fs.readFileSync(path.join(modules,'joined.runelle'),'utf8');
  const old=fs.readFileSync(path.join(modules,'readings.runelle'),'utf8');
  for (const mode of [[],['-O0'],['-g'],['-g','-O0']]) {
    for (const src of [old,demo]) check(src,'397\n1002\n1002\n',[...imports,...mode]);
  }
  for (const flip of [true,false]) for (const reverse of [true,false]) {
    const fields=flip?['left:move(b)','right:move(a)']:['left:move(a)','right:move(b)'];
    const value=flip?197:196;
    const body='using p=Pair{'+(reverse?fields.reverse():fields)+'}{'+
      'using v=borrow(p){geis v.left[0]*2+v.right[0]=='+value+'} '+
      'using f=reader(move(p)){geis f(0)=='+value+' defer live()} live()}';
    check(main(owners(body)),'2\n'+release+'0\n');
  }
  check(main('using a="A"{using b=r6_alloc(a.len()+1u64){b[1]=91 '+
    join('geis p.left[0]==65 && p.right[1]==91')+'}}'),release);
  // A joined inner block may later register another defer or return from a loop.
  check(main('for k in 0..3 {'+owners(join('live()')+
    ' defer live() if k==0 {continue} break')+'}'),('2\n'+release+'0\n').repeat(2));
  check(run('p.right[0]=90 using q=move(p){geis q.right[0]==90} live()'),release+'0\n');
  check(main('using root="xyz"{defer live() using a="A"{using b="BC"{'+join('defer live()')+
    ' defer live() using c="abcd"{live()} } defer live() } live()}'),
    '3\n'+release+'2\n1004\n1\n1\n1\n1\n1003\n');
  check(main('for i in 0..128 {'+owners(join('using f=reader(move(p)){geis f(0)==196 if i<127 {continue} break}'))+'}'),
    release.repeat(128));
  check(main(owners('using v=borrow(b){geis v[1]==67} '+join('geis p.right.len()==2u64'))),release);
  check(main('using z="A"{using a=move(z){using b="BC"{'+join('live()')+'}}}'),'2\n'+release);
  const error=pre+`
    enum R{Ok(i64),Err(i64)}
    fn step(mode:i64,n:i64)->R{if mode==n{return R::Err(n)} return R::Ok(0)}
    fn work(mode:i64)->R{
      defer live()
      using a="A"{
        let x=step(mode,1)?
        using b="BC"{
          let y=step(mode,2)?
          using p=Pair{right:move(b),left:move(a)}{
            let z=step(mode,3)?
            using f=reader(move(p)){defer live() return R::Ok(f(step(mode,4)?))}
          }
        }
      }
      return R::Err(5)
    }
    fn value(mode:i64)->i64{return match work(mode){R::Ok(n)=>n,R::Err(n)=>-n}}
  `;
  for (const mode of [0,1,2,3,4]) {
    const output=(mode===0||mode===4?'2\n':'')+(mode===1?'1001\n':release)+'0\n';
    check(error+'fn main()->i64{geis value('+mode+')=='+(mode?-mode:196)+' return 0}',output);
  }
  check(run('using f=reader(move(p)){let n=f(1)}'),'',[],2);
  check(run('let n=9223372036854775807+p.left[0]'),'',[],3);
  for (const op of ['a[0]=1','let n=b.len()','using v=borrow(a){}','using m=move(b){}',
    'let g=||->i64{a[0]}','r6_free(b)',join('')]) {
    check(run(op));
    check(main(owners(join('')+op)));
  }
  check(main('using a="A"{using b="BC"{'+join('')+'} let n=a[0]}'));
  for (const fields of ['left:move(a),right:move(a)','left:move(b),right:move(b)',
    'left:borrow(a),right:move(b)','left:move(a),right:b','left:move(a),right:"x"',
    'left:"x",right:move(b)','left:move(a),left:move(b)','left:move(a[0]),right:move(b)'])
    check(main(owners('using p=Pair{'+fields+'}{}')));
  for (const barrier of ['if true {@}','for i in 0..1 {@}','using v=borrow(a){@}',
    'using v=borrow(b){@}','defer live() @','using extra="C"{@}']) {
    check(main(owners(barrier.replace('@',join('')))));
    if (!barrier.includes('borrow(b)')) check(main('using a="A"{'+barrier.replace('@','using b="BC"{'+join('')+'}')+'}'));
  }
  check(main('using a="A"{using b="B"{using c=move(b){'+join('').replace('move(b)','move(c)')+'}}}'));
  check(main('let a="A" using b="BC"{'+join('')+'}'));
  check(main('using a=Other{left:"A",right:"B"}{using b="C"{'+join('')+'}}'));
  check(demo.replace('import meter',''),undefined,imports);
  check(demo.replace('import meter','import wrong'),undefined,imports);
  check(demo.replace('art reader','form Other{left:Handle,right:Handle} art reader')
    .replace('raw = Stereo','raw = Other'),undefined,imports);
  check(demo.replace('ward preview.left[0] == 65','right[0]=1'),undefined,imports);
  console.log({passed,refused,trapped});
} finally {
  fs.rmSync(dir,{recursive:true,force:true});
}
