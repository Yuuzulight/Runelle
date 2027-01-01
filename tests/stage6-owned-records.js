'use strict';
// node tests/stage6-owned-records.js <compiler> <runtime.o>
const assert = require('node:assert/strict');
const { spawnSync, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const [compiler, runtime] = process.argv.slice(2);
assert(compiler && runtime);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'owned-records-'));
const pre = `program
extern fn r6_free(h:Handle)->i64
extern fn r6_alloc(n:u64)->Handle
extern fn r6_len(h:Handle)->u64
extern fn r6_vheap_live_handles()->u64
extern fn r6_print_u64(n:u64)->i64
fn log()->i64 {return r6_print_u64(r6_vheap_live_handles())}
struct Packet {data:Handle}
form Payload {bytes:Handle}
`;
const main = body => 'fn main()->i64 { ' + body + ' geis r6_vheap_live_handles()==0u64 return 0 }';
let passed = 0, refused = 0, trapped = 0;
function check(code, output = '', status = 0) {
  const file = path.join(tmp, 'test' + (passed + refused + trapped));
  fs.writeFileSync(file + '.runelle', pre + code);
  const c = spawnSync(compiler, [file + '.runelle', '-o', file + '.o'], {timeout:10000});
  assert.equal(c.status, output === null ? 2 : 0, code + '\n' + c.stderr);
  if (output === null) {
    assert(!fs.existsSync(file + '.o'));
    refused++;
    return;
  }
  execFileSync('cc', ['-no-pie', file + '.o', runtime, '-Wl,-z,noexecstack', '-o', file]);
  const r = spawnSync(file, [], {timeout:3000, encoding:'utf8'});
  assert.equal(r.status, status, code + '\n' + r.stderr);
  assert.equal(r.stdout, output, code);
  if (status) trapped++; else passed++;
}
const deep = `
struct A{x:i64,y:i64}
struct B{a:A,b:A}
struct C{p:B}
struct D{l:C,r:C}
fn make()->D {
  let p=B{a:A{x:1,y:2},b:A{x:3,y:4}}
  let q=B{a:A{x:5,y:6},b:A{x:7,y:8}}
  return D{l:C{p:p},r:C{p:q}}
}
fn last(d:D)->i64{return d.r.p.b.y}
`;
try {
  check(deep + main(`
    let mut d=make()
    let old=d
    d.r.p.b.y += d.l.p.a.x
    d.l.p.a = d.r.p.b
    d.r.p.b.x = 22
    geis d.l.p.a.x==7 && d.l.p.a.y==9
    geis last(old)==8 && last(d)==9
    d.r.p = d.l.p
    d.r.p.a.x += 5
    geis d.l.p.a.x==7 && d.r.p.a.x==12 && last(d)==4
  `));
  check(deep + main('let mut d=make() d.r.p.b.y=9223372036854775807 d.r.p.b.y+=1'), '', 3);
  for (const code of [
    'struct E{d:D} '+main(''),
    'struct E{d:D,tag:i64} '+main(''),
    'struct F{x:i64,y:i64} '+main('let mut d=make() d.l.p.b=F{x:1,y:2}'),
    'export fn pass(d:D)->D{return d} '+main(''),
    main('let d=make() d.l.p.a.y=1'),
    main('let mut d=make() d.l.p.b.z=1')
  ]) check(deep + code, null);
  check(main(`
    defer log()
    using p=Packet{data:"abc"} {
      defer log()
      for i in 0u64..p.data.len() {
        using q=Payload{bytes:r6_alloc(p.data.len())} {
          defer log()
          q.bytes[i]=p.data[i]
          geis q.bytes[i]==97+i64(i)
          if i==0u64 { continue }
          break
        }
      }
      geis r6_vheap_live_handles()==1u64
    }
  `), '2\n2\n1\n0\n');
  check(`enum Size {Ok(u64),Err(u64)}
    fn size(flag:i64)->Size {
      if flag==1 {return Size::Err(19u64)}
      return Size::Ok(1u64)
    }
    fn run(flag:i64)->Size {
      using a=Packet{data:"z"} {
        defer log()
        using b=Packet{data:r6_alloc(size(flag)?)} {
          defer log()
          b.data[0]=a.data[0]
          let k=size(flag-1)?
          return Size::Ok(u64(b.data[0])+k)
        }
      }
      return Size::Err(0u64)
    }
    fn result(flag:i64)->u64{return match run(flag) {Size::Ok(n)=>n, Size::Err(n)=>n}}
  ` + main('geis result(0)==123u64 geis result(1)==19u64 geis result(2)==19u64'), '2\n1\n1\n2\n1\n');
  check(main('using b=Packet{data:r6_alloc(0u64)} { geis b.data.len()==0u64 }'));
  check(main('defer log() using b=Packet{data:"z"} { let n=b.data[-1] }'),'',2);
  for (const expr of [
    'let alias=p','let a=p.data','let x=Packet{data:p.data}','let n=u64(p.data)',
    'let f=||->i64{p.data[0]}','let s=f"{p}"','return p.data','r6_len(p.data)',
    'defer r6_free(p.data)','r6_free(p.data)','tether p.data as raw,n {}',
    'using b=Packet{data:p.data} {}','p.data="x"','p.bytes[0]=1','p[0]=2',
    'let n=p.len()', 'let x=if true {p.data} else {"z"}'
  ]) check(main('using p=Packet{data:"a"} { '+expr+' }'), null);
  for (const code of [
    main('let h="a" using p=Packet{data:h} {}'),
    main('using p=Packet{bytes:"z"} {}'),
    main('using p=Packet{data:"z",data:"x"} {}'),
    main('using p=Packet{data:"x"} {} let n=p.data[0]'),
    'struct Two{data:Handle,id:i64} '+main('using p=Two{data:"a"} {}'),
    'struct Outer{data:Packet} '+main('using p=Outer{data:"a"} {}'),
    'export struct Pub{data:Handle} '+main('using p=Pub{data:"a"} {}'),
    'struct Word{data:i64} '+main('using p=Word{data:"a"} {}')
  ]) check(code,null);
  console.log({passed, refused, trapped});
} finally { fs.rmSync(tmp, {recursive:true, force:true}); }
