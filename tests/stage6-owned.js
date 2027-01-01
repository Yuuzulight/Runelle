'use strict';
const assert = require('node:assert/strict');
const {spawnSync, execFileSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const [compiler, runtime] = process.argv.slice(2);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owned-'));
let passed = 0, refused = 0, traps = 0;
const pre = `program
extern fn r6_alloc(n:u64)->Handle
extern fn r6_free(h:Handle)->i64
extern fn r6_len(h:Handle)->u64
extern fn r6_vheap_live_handles()->u64
extern fn r6_print_u64(n:u64)->i64
fn log(n:u64)->i64 { return r6_print_u64(n + r6_vheap_live_handles()) }
`;
const main = code => pre + 'fn main()->i64 { ' + code + ' return 0 }';
function check(source, stdout='', status=0) {
  const file = path.join(dir, 'case' + (passed+refused+traps));
  fs.writeFileSync(file+'.runelle', source);
  const c = spawnSync(compiler,[file+'.runelle','-o',file+'.o'],{timeout:10000});
  assert.equal(c.status, stdout===null ? 2 : 0, source);
  if (stdout===null) {
    assert(!fs.existsSync(file+'.o'));
    refused++;
    return;
  }
  execFileSync('cc',['-no-pie',file+'.o',runtime,'-Wl,-z,noexecstack','-o',file]);
  const r = spawnSync(file,[],{timeout:3000,encoding:'utf8'});
  assert.equal(r.status,status,source);
  assert.equal(r.stdout,stdout,source);
  if (status) traps++; else passed++;
}
try {
  const app = fs.readFileSync(path.join(__dirname,'../examples/stage6/ergonomics/owned.runelle'),'utf8');
  check(app);
  check(app.replace(/\bprogram\b/g,'spell').replace(/\bfn\b/g,'art')
    .replace(/\blet\b/g,'bind').replace(/\benum\b/g,'element').replace(/\bgeis\b/g,'ward'));
  assert.deepEqual(fs.readFileSync(path.join(dir,'case0.o')), fs.readFileSync(path.join(dir,'case1.o')));
  check(main(`
    defer log(0u64)
    using outer = "abc" {
      defer log(0u64)
      for i in 0u64..outer.len() {
        using inner = r6_alloc(1u64) {
          defer log(0u64)
          inner[0]=outer[i]
          geis inner[0]==outer[i]
          if i==0u64 { continue }
          break
        }
      }
      geis r6_vheap_live_handles()==1u64
    }
    geis r6_vheap_live_handles()==0u64
  `),'2\n2\n1\n0\n');
  check(pre+`
    fn byte()->i64 {
      using bytes="abc" { defer log(0u64) return bytes[2] }
      return 0
    }
    fn main()->i64 { geis byte()==99 geis r6_vheap_live_handles()==0u64 return 0 }
  `,'1\n');
  check(main('let n=if true { using z=r6_alloc(0u64) { geis z.len()==0u64 } 1 } else { 2 } geis n==1 geis r6_vheap_live_handles()==0u64'));
  check(pre+'fn using(v:i64)->i64{return v} fn main()->i64 { geis using(3)==3 return 0 }');
  // Fatal faults keep the process-termination policy, including no defer side effects.
  check(main('defer log(0u64) using h="x" { let n=h[1] }'),'',2);
  check(main('defer log(0u64) using h="x" { let mut x=9223372036854775807 x+=h[0] }'),'',3);
  for (const body of [
    'let show=||->str { f"{h}" }','let s=f"{h}"','let alias=h','return h','r6_free(h)','defer r6_free(h)','h="replaced"',
    'let raw=u64(h)','let read=||->i64 { h[0] }','let n=h.len(1)',
    'using alias=h {}','using h="another" {}','tether h as p,n {}',
    'let b=if true { h } else { "x" }','r6_len(h)'
  ]) check(main('using h="x" { '+body+' }'),null);
  for (const code of ['using h=r6_alloc(1) {}','using h=r6_alloc() {}','using h=Handle(0u64) {}',
    'using h="x" {} let a=h[0]','using h="x" {} h[0]=3','using h=r6_alloc(0u64,1u64) {}'])
    check(main(code),null);
  check(pre+'struct Box { h:Handle } fn main()->i64 { using h="x" { let b=Box{h:h} } return 0 }',null);
  check(main('using h="x" {}').replace('extern fn r6_free(h:Handle)->i64','fn r6_free(h:Handle)->i64{return 0}'),null);
  check(main('using h="x" {}').replace('extern fn r6_free(h:Handle)->i64',''),null);
  check(main('using h="x" {}').replace('r6_free(h:Handle)','r6_free(h:i64)'),null);
  check(main('using h="x" { let x=h[0] }').replace('program','program struct ByteBox { raw:Handle } extern fn r6_get8(h:ByteBox,i:u64)->i64'),null);
  check(main('using h="x" {}').replace('program','program extern fn r6_str_from_ro(n:u64)->i64'),null);
  console.log({passed,refused,traps});
} finally {
  fs.rmSync(dir,{recursive:true,force:true});
}
