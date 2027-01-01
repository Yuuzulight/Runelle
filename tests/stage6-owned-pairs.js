'use strict';
// node tests/stage6-owned-pairs.js <compiler> <runtime.o>
const assert = require('node:assert/strict');
const { spawnSync, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const [compiler, runtime] = process.argv.slice(2);
assert(compiler && runtime);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owned-pairs-'));
const pre = `program
extern fn r6_free(h:Handle)->i64
extern fn r6_alloc(n:u64)->Handle
extern fn r6_len(h:Handle)->u64
extern fn r6_vheap_live_handles()->u64
extern fn r6_print_u64(n:u64)->i64
fn log()->i64 { return r6_print_u64(r6_vheap_live_handles()) }
struct Pair { left:Handle, right:Handle }
form Renamed { input:Handle, output:Handle }
`;
const main = x => 'fn main()->i64 { '+x+' geis r6_vheap_live_handles()==0u64 return 0 }';
const pair = x => 'using p=Pair{right:"BC",left:"A"} { '+x+' }';
let passed = 0, refused = 0, trapped = 0;
function check(code, output = '', status = 0) {
  const file = path.join(dir, 'case'+(passed+refused+trapped));
  fs.writeFileSync(file+'.runelle', pre+code);
  const c = spawnSync(compiler,[file+'.runelle','-o',file+'.o'],{timeout:10000});
  assert.equal(c.status, output === null ? 2 : 0, code+'\n'+c.stderr);
  if (output === null) {
    assert(!fs.existsSync(file+'.o'));
    refused++;
    return;
  }
  execFileSync('cc',['-no-pie',file+'.o',runtime,'-Wl,-z,noexecstack','-o',file]);
  const r = spawnSync(file,[],{timeout:3000,encoding:'utf8'});
  assert.equal(r.status,status,code+'\n'+r.stderr);
  assert.equal(r.stdout,output,code);
  if (status) trapped++; else passed++;
}
try {
  check(main(pair(`
    geis p.left.len()==1u64 && p.right.len()==2u64
    using b=borrow(p) {
      using c=borrow(b) { geis c.right[1]==67 && c.left[0]==65 }
      geis b.right[0]==66 && p.left[0]==65
    }
    p.left[0]=p.right[1]
    using m=move(p) {
      using n=move(m) {
        n.right[1]=42
        using view=borrow(n) { geis view.left[0]==67 && view.right[1]==42 }
        defer log()
      }
      log()
    }
    log()
  `)), '2\n0\n0\n');
  check(main(`
    using seed="ok" {
      for i in 0..128 {
        using x=Renamed{input:r6_alloc(seed.len()),output:"yy"} {
          using y=move(x) {
            y.input[0]=seed[0]
            y.output[0]=y.input[0]+1
            geis y.input[0]==111 && y.output[0]==112
            geis r6_vheap_live_handles()==3u64
            if i<63 {continue}
            if i==127 {break}
          }
          geis r6_vheap_live_handles()==1u64
        }
      }
      geis r6_vheap_live_handles()==1u64
    }
  `));
  // Observe the precise acquisition prefix from live counts, including
  // an unrelated outer owner and failure while computing the second size.
  const fault = `
    enum Size { Ok(u64), Err(u64) }
    fn size(k:u64,fail:u64)->Size {
      log()
      if fail==k {return Size::Err(k)}
      return Size::Ok(k)
    }
    fn run(fail:u64)->Size {
      using root="x" {
        defer log()
        using p=Pair{right:r6_alloc(size(1u64,fail)?),left:r6_alloc(size(2u64,fail)?)} {
          using m=move(p) {
            using b=borrow(m) {
              defer log()
              let n=size(3u64,fail)?
              return Size::Ok(100u64*b.left.len()+10u64*b.right.len()+n)
            }
          }
        }
      }
      return Size::Err(9u64)
    }
    fn result(i:u64)->u64 {return match run(i) { Size::Ok(v)=>v, Size::Err(e)=>e+1000u64 }}
  `;
  for (const [fail, result, output] of [
    [1,1001,'1\n1\n'], [2,1002,'1\n2\n1\n'],
    [3,1003,'1\n2\n3\n3\n1\n'], [0,213,'1\n2\n3\n3\n1\n']
  ]) check(fault+main(`geis result(${fail}u64)==${result}u64`), output);
  check(main('using p=Pair{left:"",right:r6_alloc(0u64)} {geis p.left.len()==0u64 && p.right.len()==0u64}'));
  check(main(pair('defer log() let n=p.left[1]')), '', 2);
  check(main(pair('defer log() p.right[-1]=3')), '', 2);
  for (const field of ['left','right']) {
    for (const body of [
      'let raw=p.@','return p.@','let n=u64(p.@)','r6_free(p.@)','defer r6_free(p.@)',
      'let f=||->i64 {p.@[0]}','using q=move(p.@){}','using q=borrow(p.@){}',
      'using b=borrow(p){p.@[0]=1}','using b=borrow(p){b.@[0]=1}',
      'using b=borrow(p){using c=borrow(b){} b.@[0]=1}',
      'using m=move(p){let n=p.@[0]}','using m=move(p){} p.@[0]=1',
      'using m=move(p){} let n=p.@.len()'
    ]) check(main(pair(body.replaceAll('@',field))),null);
  }
  for (const body of ['let a=p','let x=p.input[0]','p.output[0]=1',
    'using b=borrow(p){using c=move(b){}}','using b=move(p){let n=b.input.len()}',
    'defer log() using m=move(p){}','if true {using m=move(p){}}'])
    check(main(pair(body)),null);
  for (const fields of ['left:"a"', 'left:"a",left:"b"', 'right:"a",input:"b"',
    'left:"a",right:"b",left:"c"', 'left:"a",right:h','left:"a",right:r6_alloc(1)',
    'left:"a",right:r6_alloc(p.left.len())'])
    check(main('let h="x" using p=Pair{'+fields+'} {}'),null);
  for (const decl of ['struct Bad{a:Handle,b:i64}','struct Bad{a:i64,b:Handle}',
    'struct Bad{a:Handle,b:Handle,c:Handle}','export struct Bad{a:Handle,b:Handle}',
    'struct Bad{a:Pair}'])
    check(decl+' '+main('using p=Bad{a:"a",b:"b"} {}'),null);
  console.log({passed,refused,trapped});
} finally {
  fs.rmSync(dir,{recursive:true,force:true});
}
