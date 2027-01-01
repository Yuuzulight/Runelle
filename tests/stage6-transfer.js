'use strict';
// node tests/stage6-transfer.js <compiler> <runtime.o>
const assert = require('node:assert/strict');
const { spawnSync, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const [compiler, runtime] = process.argv.slice(2);
assert(compiler && runtime);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'transfer-'));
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
function check(code, output = '', status = 0, header = pre) {
  const file = path.join(tmp, 'test' + (passed + refused + trapped));
  fs.writeFileSync(file + '.runelle', header + code);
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
try {
  const sample = fs.readFileSync(path.join(__dirname,'../examples/stage6/ergonomics/transfer.runelle'),'utf8');
  check(sample,'133\n',0,'');
  const spell = sample.replace(/\b(program|struct|fn|geis)\b/g,
    w=>({program:'spell',struct:'form',fn:'art',geis:'ward'})[w]);
  check(spell,'133\n',0,'');
  assert.deepEqual(fs.readFileSync(path.join(tmp,'test0.o')),fs.readFileSync(path.join(tmp,'test1.o')));
  // Contextual operators must not reserve ordinary names.
  check('fn move(n:i64)->i64{return n+1} fn borrow(n:i64)->i64{return n-1} '+
    main('geis move(borrow(5))==5'));
  for (const [value, field] of [['"AB"', ''], ['Packet{data:"AB"}', '.data']]) {
    const scope = body => 'using a='+value+' { '+body.replaceAll('@',field)+' }';
    check(main(scope(`
      using b=borrow(a) {
        using c=borrow(b) { geis c@[0]==a@[0] }
        using d=borrow(a) { geis d@.len()==b@.len() }
      }
      a@[1]=88
      using x=move(a) {
        using y=move(x) {
          defer log()
          y@[0]=77
          geis y@[0]==77 && y@[1]==88
        }
        log()
      }
      defer log()
    `)), '1\n0\n0\n');
    check(main('for i in 0..4 {'+scope(`
      using b=move(a) {
        using c=borrow(b) {
          defer log()
          if i==0 {continue}
          if i==1 {break}
        }
      }
    `)+'} log()'), '1\n1\n0\n');
    check(`enum Result {Ok(i64),Err(i64)}
      fn gate(x:i64)->Result { if x==0{return Result::Err(9)} return Result::Ok(1) }
      fn run(x:i64)->Result {
        defer log()
        ${scope('using b=move(a){using c=borrow(b){defer log() let n=gate(x)? return Result::Ok(c@[0]+n)}}')}
        return Result::Err(0)
      }
      fn val(x:i64)->i64 {return match run(x){Result::Ok(n)=>n,Result::Err(e)=>e}}
    `+main('geis val(0)==9 geis val(1)==66'),'1\n0\n1\n0\n');
    check(main(scope('defer log() using b=borrow(a){let n=b@[2]}')), '', 2);
    const refuse = body => check(main(scope(body)),null);
    for (const op of [
      'a@[0]=0','b@[1]=0','using c=move(a){}','using c=move(b){}',
      'let h=b@','let h=b','let n=u64(b@)','let f=||->i64{b@[0]}',
      'defer r6_free(b@)','tether b@ as p,n{}','let x=f"{b}"',
      'using c=borrow(a){} a@[0]=1','using c=borrow(b){} b@[1]=2'
    ]) refuse('using b=borrow(a){'+op+'}');
    for (const op of ['a@[0]=0','let n=a@.len()','let n=a@[0]','using c=move(a){}','using c=borrow(a){}']) {
      refuse('using b=move(a){'+op+'}');
      refuse('using b=move(a){} '+op);
    }
    for (const body of ['if true{using b=move(a){}}','while false{using b=move(a){}}',
      'defer log() using b=move(a){}','using other="x"{using b=move(a){}}',
      'using a=move(a){}','using b=borrow(a){} let x=b@[1]']) refuse(body);
  }
  for (const body of ['let h="x" using b=move(h){}','let h="x" using b=borrow(h){}',
    'using a=Packet{data:"x"}{using b=borrow(a){let n=b.bytes[0]}}',
    'using a=Packet{data:"x"}{using b=move(a.data){}}']) check(main(body),null);
  console.log({passed,refused,trapped});
} finally {
  fs.rmSync(tmp,{recursive:true,force:true});
}
